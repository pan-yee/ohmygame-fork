import { useEffect, useId, useRef, useState } from "react";
import type { FirstMessage } from "./project-create-dialog.js";
import type { ProjectState } from "../shared/contracts.js";
import {
  factoryStages,
  type FactoryBrief,
  type FactoryRun,
  type FactoryState,
} from "../shared/game-factory.js";
import gameRoutes from "../../plugins/game-route-starters/routes.json" with { type: "json" };
import { request } from "./api.js";
import { saveBeforeLeaving } from "./app-navigation.js";
import { formatBytes } from "./format-bytes.js";
import { language, t } from "./i18n.js";
import {
  Alert,
  Button,
  CodeBlock,
  Field,
  Input,
  Loading,
  Progress,
  Select,
  Table,
} from "./ui/index.js";
import { saveNewGameLayout } from "./workspace-layout.js";
import "./route-generation.css";

const engines = { webgl: "WebGL", godot: "Godot 4" };
type Route = {
  genre: NonNullable<FactoryBrief["route"]>["genre"];
  rendering: string;
  engine: string;
};
function routeName(route: Pick<Route, "genre" | "rendering">) {
  return (
    gameRoutes.presets[route.genre].labels[language] + " · " + route.rendering
  );
}
function routeError(cause: unknown) {
  return (cause instanceof Error ? cause.message : String(cause)).replace(
    /Game Factory|游戏工厂/gi,
    t("gameFactory.start"),
  );
}
const endpoint = "/game-factory";

export type GenerationEngine = "route" | FactoryBrief["engine"];

export function useRouteGeneration(
  enabled: boolean,
  route: Route,
  mode: GenerationEngine,
  onImported: (project: ProjectState) => void,
  onSubmit: (message: FirstMessage, clearDraft: () => void) => void,
  creating: boolean,
) {
  const [state, setState] = useState<FactoryState>();
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [selection, setSelection] = useState<string>();
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const submitting = useRef(false);
  type Intent = { message: FirstMessage; clear: () => void; target: Route };
  const intent = useRef<(Intent & { id: string }) | undefined>(undefined);
  const [prepared, setPrepared] = useState<{
    id: string;
    project: ProjectState;
    target: Route;
  }>();
  const mounted = useRef(true);
  const formId = useId();
  const running = state?.runs.find((item) => item.status === "running");
  const run = state?.runs.find((item) => item.id === selection);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // Pause polling around writes so a stale snapshot can't replace a newly started run.
  useEffect(() => {
    if (!enabled) {
      intent.current = undefined;
      setSelection(undefined);
      setError(undefined);
      setState(undefined);
      return;
    }
    if (pending) return;
    const controller = new AbortController();
    let timer: number;
    async function load() {
      try {
        const next = await request<FactoryState>(endpoint, {
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        setState(next);
        const active = next.runs.find((item) => item.status === "running");
        // Stay on a resumed older run after completion changes the list order.
        setSelection((id) => id ?? active?.id ?? "");
        if (active) timer = window.setTimeout(load, 1000);
      } catch (cause) {
        if (!controller.signal.aborted) setError(routeError(cause));
      }
    }
    void load();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [enabled, pending, refresh]);

  // Only the submit that started this run may continue automatically. Loading
  // history, remounting or polling must never send a model request by itself.
  async function finish(candidate: FactoryRun, next: Intent) {
    if (submitting.current || candidate.status !== "succeeded") return;
    submitting.current = true;
    setPending(true);
    setError(undefined);
    try {
      await saveBeforeLeaving();
      if (!mounted.current) return;
      const { message, clear } = next;
      const target =
        prepared?.id === candidate.id ? prepared.target : next.target;
      const project =
        prepared?.id === candidate.id
          ? prepared.project
          : await request<ProjectState>(
              endpoint + "/" + encodeURIComponent(candidate.id) + "/import",
              {
                method: "POST",
                body: JSON.stringify(
                  candidate.engine === "godot"
                    ? {}
                    : { engine: target.engine, idea: message.prompt },
                ),
              },
            );
      if (!mounted.current) return;
      setPrepared({ id: candidate.id, project, target });
      saveNewGameLayout(project);
      if (!message.prompt.trim() && !message.attachments.length) {
        clear?.();
        onImported(project);
      } else {
        onSubmit(
          {
            ...message,
            preparedProject: project,
            production: { ...target, idea: message.prompt },
            type: project.pluginType?.id ?? project.type,
          },
          clear,
        );
      }
    } catch (cause) {
      if (mounted.current) setError(routeError(cause));
    } finally {
      submitting.current = false;
      if (mounted.current) setPending(false);
    }
  }

  useEffect(() => {
    const next = intent.current;
    if (
      !enabled ||
      pending ||
      !next ||
      next.id !== run?.id ||
      run.status !== "succeeded"
    )
      return;
    intent.current = undefined;
    void finish(run, next);
  }, [enabled, pending, run]);

  async function submit(
    action: "start" | "resume" | "pause",
    brief?: FactoryBrief,
    next?: Intent,
  ) {
    if (submitting.current || !state?.available || (!brief && !run)) return;
    submitting.current = true;
    setPending(true);
    setError(undefined);
    try {
      const url = run
        ? endpoint + "/" + encodeURIComponent(run.id) + "/" + action
        : endpoint;
      const updated = await request<FactoryRun>(url, {
        method: "POST",
        body: JSON.stringify(brief ?? {}),
      });
      if (!mounted.current) return;
      if (next) intent.current = { ...next, id: updated.id };
      setSelection(updated.id);
      setState({
        ...state,
        runs: [updated, ...state.runs.filter((item) => item.id !== updated.id)],
      });
    } catch (cause) {
      setError(routeError(cause));
    } finally {
      submitting.current = false;
      setPending(false);
    }
  }

  function start(message: FirstMessage, clear: () => void) {
    if (creating || pending || submitting.current || running) return;
    if (!state?.available) {
      if (
        !run &&
        mode === "route" &&
        (message.prompt.trim() || message.attachments.length)
      )
        onSubmit(message, clear);
      return;
    }
    if (run) {
      const target = run.route
        ? {
            genre: run.route.genre,
            rendering: run.route.rendering,
            engine: run.route.targetEngine ?? "Three.js",
          }
        : {
            genre: "towerDefense" as const,
            rendering: "3D",
            engine: engines[run.engine],
          };
      void finish(run, { message, clear, target });
      return;
    }
    const form = document.getElementById(formId) as HTMLFormElement | null;
    if (!form?.reportValidity()) return;
    const values = new FormData(form);
    const rendering =
      route.rendering === "3D" || route.rendering === "2.5D"
        ? route.rendering
        : "2D";
    void submit(
      "start",
      {
        engine: mode === "godot" ? "godot" : "webgl",
        ...(mode === "route" && {
          route: {
            genre: route.genre,
            rendering,
            locale: language,
            targetEngine: route.engine,
          },
        }),
        title: String(values.get("title")).trim(),
        waves: Number(values.get("waves") ?? 1),
        seed: Number(values.get("seed")),
        retries: Number(values.get("retries")),
      },
      { message, clear, target: route },
    );
  }

  const actions = (
    <div className="route-generation-actions">
      {state?.available && run && (
        <>
          {!running && (
            <Button
              disabled={pending || creating}
              onClick={() => {
                intent.current = undefined;
                setPrepared(undefined);
                setDraft({});
                setSelection("");
                setError(undefined);
              }}
            >
              {t("gameFactory.new")}
            </Button>
          )}
          {!running && (
            <Button
              variant={run.status === "succeeded" ? "secondary" : "primary"}
              disabled={pending || creating}
              onClick={() => void submit("resume")}
            >
              {run.status === "succeeded"
                ? t("gameFactory.recheck")
                : t("gameFactory.resume")}
            </Button>
          )}
          {run.status === "running" && (
            <Button
              disabled={pending || creating}
              onClick={() => void submit("pause")}
            >
              {t("gameFactory.pause")}
            </Button>
          )}
        </>
      )}
    </div>
  );
  const body = (
    <div className="route-generation">
      {!state && !error && <Loading />}
      {state && !state.available && (
        <Alert title={t("gameFactory.unavailable")}>
          {t("gameFactory.setup")}
        </Alert>
      )}
      {state && state.runs.length > 0 && (
        <Select<string>
          label={t("gameFactory.history")}
          placeholder={t("gameFactory.history")}
          value={run?.id}
          disabled={pending || creating || !!running}
          onChange={(id) => {
            intent.current = undefined;
            setPrepared(undefined);
            setSelection(id);
            setError(undefined);
          }}
          options={state.runs.map((item) => ({
            value: item.id,
            label: `${item.title} · ${item.route ? routeName(item.route) : engines[item.engine]} · ${new Date(item.createdAt).toLocaleString(language)}`,
            description: t(`gameFactory.status.${item.status}`),
          }))}
        />
      )}
      {run ? (
        <RunDetails run={run} />
      ) : (
        state?.available && (
          <BriefForm
            draft={draft}
            onEdit={(name, value) =>
              setDraft((old) => ({ ...old, [name]: value }))
            }
            mode={mode}
            route={route}
            id={formId}
            disabled={pending || creating}
          />
        )
      )}
      {error && (
        <Alert
          title={t("gameFactory.error")}
          tone="danger"
          action={
            <Button
              size="sm"
              onClick={() => {
                setError(undefined);
                setRefresh((n) => n + 1);
              }}
            >
              {t("common.refresh")}
            </Button>
          }
        >
          {error}
        </Alert>
      )}
    </div>
  );
  return {
    body,
    actions,
    pending,
    run,
    start,
    ready: !!state?.available,
    loading: !state && !error,
    canStart:
      !running && (!run || (run.status === "succeeded" && !!state?.available)),
  };
}

function BriefForm({
  draft,
  onEdit,
  mode,
  route,
  id,
  disabled,
}: {
  draft: Record<string, string>;
  onEdit: (name: string, value: string) => void;
  mode: GenerationEngine;
  route: Route;
  id: string;
  disabled: boolean;
}) {
  const template = mode === "route";
  const tower = route.genre === "towerDefense";
  return (
    <form
      id={id}
      data-tower={tower}
      onSubmit={(event) => event.preventDefault()}
    >
      <Field label={t("gameFactory.titleLabel")}>
        {(field) => (
          <Input
            {...field}
            name="title"
            required
            pattern="(?=.*\S)[^<>\x00-\x1f]+"
            title={t("gameFactory.titleHint")}
            maxLength={60}
            value={
              draft.title ??
              (template ? routeName(route) : t("gameFactory.defaultTitle"))
            }
            onChange={(e) => onEdit("title", e.currentTarget.value)}
            disabled={disabled}
          />
        )}
      </Field>
      {(
        [
          ["waves", 1, 20, 4],
          ["seed", 0, 2147483647, 731],
          ["retries", 0, 3, 0],
        ] as const
      )
        .filter(([key]) => tower || key !== "waves")
        .map(([key, min, max, value]) => (
          <Field label={t(`gameFactory.${key}`)} key={key}>
            {(field) => (
              <Input
                {...field}
                type="number"
                required
                min={min}
                max={max}
                name={key}
                value={draft[key] ?? value}
                onChange={(e) => onEdit(key, e.currentTarget.value)}
                disabled={disabled}
              />
            )}
          </Field>
        ))}
      {mode === "godot" && <p>{t("gameFactory.godot")}</p>}
    </form>
  );
}

function RunDetails({ run }: { run: FactoryRun }) {
  const done = factoryStages.filter((stage) =>
    ["succeeded", "cached"].includes(run.stages[stage] ?? ""),
  ).length;
  return (
    <>
      <p>
        {run.route
          ? routeName(run.route) +
            " · " +
            (run.route.targetEngine ?? "Three.js")
          : t("gameFactory.defaultTitle") + " · " + engines[run.engine]}
      </p>
      <div className="factory-summary" role="status">
        <strong data-status={run.status}>
          {t(`gameFactory.status.${run.status}`)} · {done}/
          {factoryStages.length}
        </strong>
        <span>
          {run.route && run.route.genre !== "towerDefense"
            ? t("gameFactory.routeSummary", {
                seed: run.seed,
                retries: run.retries,
              })
            : t("gameFactory.summary", {
                waves: run.waves,
                seed: run.seed,
                retries: run.retries,
              })}
        </span>
      </div>
      <Progress
        label={t("gameFactory.progress")}
        value={done / factoryStages.length}
        tone={run.status === "succeeded" ? "success" : "ink"}
      />
      <div className="factory-results">
        <ol>
          {factoryStages.map((stage) => {
            const status = run.stages[stage] ?? "pending";
            return (
              <li key={stage}>
                <span>{t(`gameFactory.stages.${stage}`)}</span>
                <span data-status={status}>
                  {t(`gameFactory.status.${status}`)}
                </span>
              </li>
            );
          })}
        </ol>
        {run.assets.length > 0 && (
          <Table
            label={t("gameFactory.assets")}
            rows={run.assets}
            rowKey={(asset) => asset.name}
            columns={[
              {
                key: "name",
                width: "46%",
                header: t("gameFactory.assets"),
                cell: (asset) => (
                  <span title={`${asset.name} · SHA-256 ${asset.sha256}`}>
                    {asset.name}
                  </span>
                ),
              },
              {
                key: "triangles",
                header: t("gameFactory.triangles"),
                align: "right",
                cell: (asset) => asset.triangles.toLocaleString(language),
              },
              {
                key: "size",
                header: t("gameFactory.size"),
                align: "right",
                cell: (asset) => formatBytes(asset.bytes),
              },
            ]}
          />
        )}
      </div>
      {run.status === "running" && <p>{t("gameFactory.background")}</p>}
      {run.status === "succeeded" && run.engine === "godot" && (
        <p>{t("gameFactory.godot")}</p>
      )}
      {run.error && (
        <Alert tone="danger" title={t(`gameFactory.status.${run.status}`)}>
          {routeError(run.error)}
        </Alert>
      )}
      {run.status === "succeeded" && run.packagePath && (
        <CodeBlock code={run.packagePath} title={t("gameFactory.zip")} />
      )}
    </>
  );
}
