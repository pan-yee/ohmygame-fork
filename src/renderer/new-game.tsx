import { useEffect, useLayoutEffect, useRef, useState } from "react";
import gameRoutes from "../../plugins/game-route-starters/routes.json" with { type: "json" };
import type {
  PluginMention,
  ProjectState,
  PromptAttachment,
  PromptImage,
  PromptMode,
} from "../shared/contracts.js";
import { projectTypeForCreation } from "../shared/project-runtime.js";
import { FilePlus, FolderOpen, Plug } from "./icons.js";
import { useRouteGeneration, type GenerationEngine } from "./route-generation.js";
import {
  pickProjectFolder,
  ProjectCreateDialog,
  type FirstMessage,
} from "./project-create-dialog.js";
import { ProjectPromptCreator } from "./project-prompt-creator.js";
import {
  isAppProjectType,
  ProjectTypeIcon,
  projectTypeDescription,
} from "./project-types.js";
import {
  CORE_CREATION_TYPES,
  projectCreationType,
  projectTypeChoiceLabel,
  usePluginProjectTypes,
} from "./project-type-choices.js";
import { createProject, readProjectTypeCover, type AvailableProjectType } from "./api.js";
import { createdProjectView, settingsHash } from "./routes.js";
import { PLUGIN_TYPE_IMAGE, TYPE_IMAGES } from "./project-type-images.js";
import { PluginGlyph } from "./plugin-icons.js";
import { Button, Dialog, Field, Select } from "./ui/index.js";
import { leave, saveBeforeLeaving } from "./app-navigation.js";
import { language, t } from "./i18n.js";
import "./new-game.css";

type GameRoutePreset = keyof typeof gameRoutes.presets;
const gameRoutePresets = Object.keys(gameRoutes.presets) as GameRoutePreset[];
const defaultGameRoute = gameRoutePresets[0]!;

function routeDefaults(genre: GameRoutePreset) {
  return { genre, rendering: gameRoutes.presets[genre].rendering, engine: "Three.js" };
}

type RouteChoices = ReturnType<typeof routeDefaults>;

function routePrompt({ genre, rendering, engine }: RouteChoices, idea: string, prepared = false): string {
  if (engine === "Godot 4") return [
    "Continue the verified Godot 4 camp prototype already in this project. Read project.godot, game_spec.json and qa_report.json. Only work on level 01.",
    idea,
    "Use local assets or existing subscriptions. Do not make paid calls. Run the Godot checks after changes, fix failures, and show evidence for human approval before expanding. Do not publish.",
  ].join("\n");
  return [
    "Follow the final project choices below. Use the game-route-starter skill if available.",
    `Genre: ${gameRoutes.presets[genre].labels.en}`,
    `Rendering: ${rendering}`,
    `Engine: ${engine}`,
    "",
    idea,
    "",
    ...(prepared ? [
      "Continue in this existing project. The tested reference is index.html. Read game_spec.json, qa_report.json and the prototype field in design/level-blueprint.json. Its tests cover the starter only.",
      "First break the idea down into rules, assets and acceptance cases. Adapt the starter sources when available. Implement the chosen target engine, including porting the reference if needed. Keep index.html playable and build the candidate in dist/. Use approved tools only, without purchases or publishing.",
    ] : []),
    "Read design/level-blueprint.json, data/level-01.json and starter/mechanics.mjs first. Adapt the proposed mechanics to the user's idea. Use local assets or existing subscription tools only. No paid APIs.",
    "Follow design/production.md. Build only level-01. Check routeSupport and implement a real graphics adapter if needed. Convert blueprint.playtest and previousBenchmark.regressionChecks into desktop and touch cases. Record structured observations and all blockers.",
    "Run the blueprint verify command after building dist. Read review/status.json on failure, fix the cause and retry up to three times within this task. Never bypass a failed check or self-approve. Run check_first_level and present the package and evidence for explicit approval.",
  ].join("\n");
}

// Every way to start a game opens one dialog: Home's type cards, its
// 直接描述, ⌘N, the command menu and the project rail's +. The dialog keeps
// Home's prompt (one draft), so switching types or closing loses nothing.

const OPEN_EVENT = "ohmygame:new-game";
const TYPE_KEY = "ohmygame.home.projectType";

export interface NewGameRequest {
  /** The type to start with: an app type or a plugin's `publisher/name:type`. */
  type?: string;
  /** The card it was opened from, so the dialog grows out of it. */
  from?: Element | null;
  /** Show the card's title and art while the dialog refreshes the available types. */
  initialTypes?: readonly AvailableProjectType[];
  /** Skip the prompt: a blank project, or a folder to open or import. */
  start?: "blank" | "import";
}

/** Opens the new game dialog wherever the app is. */
export function openNewGame(request: NewGameRequest = {}): void {
  const from = request.from?.getBoundingClientRect();
  window.dispatchEvent(
    new CustomEvent<OpenDetail>(OPEN_EVENT, {
      detail: { type: request.type, from, start: request.start, initialTypes: request.initialTypes },
    }),
  );
}

function rememberedType(): string {
  try {
    const saved = localStorage.getItem(TYPE_KEY);
    // Remove with the local Interactive Story project migration after its compatibility window.
    return saved === "interactive-story"
      ? CORE_CREATION_TYPES[0]
      : projectTypeForCreation(saved ?? CORE_CREATION_TYPES[0]);
  } catch {
    return CORE_CREATION_TYPES[0];
  }
}

interface OpenDetail {
  type?: string;
  from?: DOMRect;
  initialTypes?: readonly AvailableProjectType[];
  start?: "blank" | "import";
}

/** What the project dialog opens with once the person has said what to make. */
interface CreateRequest {
  firstMessage?: FirstMessage;
  route?: RouteChoices;
  clearDraft?: () => void;
  workspacePath?: string;
  type?: string;
}

export function NewGameHost({
  onCreate,
  onOpen,
}: {
  onCreate: (
    project: ProjectState,
    conversationId: string,
    prompt: string,
    mentions: PluginMention[],
    images: PromptImage[],
    mode: PromptMode,
    attachments?: PromptAttachment[],
  ) => void;
  onOpen: (projectId: string, view?: "design") => void;
}) {
  const [open, setOpen] = useState<{ type: string; from?: DOMRect; initialTypes?: readonly AvailableProjectType[] }>();
  const [route, setRoute] = useState(() => routeDefaults(defaultGameRoute));
  const [creating, setCreating] = useState<CreateRequest>();
  const [creatingBlank, setCreatingBlank] = useState(false);
  const [error, setError] = useState<string>();
  const blankInFlight = useRef(false);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    const onOpenRequest = (event: Event) => {
      const detail = (event as CustomEvent<OpenDetail>).detail ?? {};
      setError(undefined);
      if (detail.start === "blank") setCreating({ type: detail.type });
      else if (detail.start === "import") void importFolder();
      else
        setOpen({ type: detail.type ? projectTypeForCreation(detail.type) : rememberedType(), from: detail.from, initialTypes: detail.initialTypes });
    };
    // Leaving for another page, such as Settings from the model picker, closes the
    // dialog; what was typed stays as a draft.
    const onNavigate = () => setOpen(undefined);
    window.addEventListener(OPEN_EVENT, onOpenRequest);
    window.addEventListener("hashchange", onNavigate);
    return () => {
      window.removeEventListener(OPEN_EVENT, onOpenRequest);
      window.removeEventListener("hashchange", onNavigate);
    };
  }, []);

  function openExisting(projectId: string): void {
    setCreating(undefined);
    setOpen(undefined);
    leave(() => onOpen(projectId));
  }

  // An existing folder opens its project if it has one, or becomes a new project's workspace.
  async function importFolder(): Promise<void> {
    setError(undefined);
    try {
      const picked = await pickProjectFolder();
      if (!picked) return;
      if ("owner" in picked) openExisting(picked.owner.id);
      else {
        setOpen(undefined);
        setCreating({ workspacePath: picked.path });
      }
    } catch (cause) {
      setOpen((current) => current ?? { type: CORE_CREATION_TYPES[0] });
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }

  // The type is already chosen and validated in NewGameDialog; create directly with defaults and keep errors in place.
  async function createBlank(type: string): Promise<void> {
    if (blankInFlight.current || creating?.firstMessage) return;
    blankInFlight.current = true;
    setError(undefined);
    setCreatingBlank(true);
    try {
      await saveBeforeLeaving();
      if (!mounted.current) return;
      const project = await createProject(projectCreationType(type));
      if (!mounted.current) return;
      setOpen(undefined);
      onOpen(project.id, createdProjectView(project.type));
    } catch (cause) {
      if (mounted.current)
        setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      blankInFlight.current = false;
      if (mounted.current) setCreatingBlank(false);
    }
  }

  function chooseType(type: string): void {
    try {
      localStorage.setItem(TYPE_KEY, type);
    } catch {
      /* The choice still applies to this dialog. */
    }
    setOpen((current) => current && { ...current, type });
  }

  const busy = !!creating?.firstMessage || creatingBlank;

  return (
    <>
      {open ? (
        <NewGameDialog
          type={open.type}
          from={open.from}
          initialTypes={open.initialTypes}
          route={route}
          onRoute={setRoute}
          sending={busy}
          error={error}
          onType={chooseType}
          onClose={() => { if (!busy) setOpen(undefined); }}
          onSubmit={(firstMessage, clearDraft) =>
            setCreating(open.type === gameRoutes.projectType ? {
              firstMessage: { ...firstMessage, production: firstMessage.production ?? { ...route, idea: firstMessage.prompt } },
              clearDraft, route: firstMessage.production ? { ...route, ...firstMessage.production, genre: firstMessage.production.genre as GameRoutePreset } : route,
            } : { firstMessage, clearDraft })
          }
          onBlank={(type) => void createBlank(type)}
          onImport={() => void importFolder()}
          onImported={(project) => {
            setOpen(undefined);
            onOpen(project.id, createdProjectView(project.type));
          }}
        />
      ) : null}
      {/* The project dialog shows only for what needs the person when a prompt starts it. */}
      {creating ? (
        <ProjectCreateDialog
          firstMessage={creating.firstMessage}
          direct={!!creating.firstMessage}
          initialType={creating.type}
          initialWorkspacePath={creating.workspacePath}
          onClose={() => setCreating(undefined)}
          onOpenProject={openExisting}
          onCreated={(project, start) => {
            setCreating(undefined);
            setOpen(undefined);
            if (start) {
              creating.clearDraft?.();
              if (creating.route) setRoute(routeDefaults(defaultGameRoute));
              onCreate(
                project,
                start.conversationId,
                creating.route && (project.type === "web-game" || creating.route.engine === "Godot 4") ? routePrompt(creating.route, start.prompt, !!creating.firstMessage?.preparedProject) : start.prompt,
                start.mentions,
                [],
                start.mode,
                start.attachments,
              );
            } else onOpen(project.id, createdProjectView(project.type));
          }}
        />
      ) : null}
    </>
  );
}

function NewGameDialog({
  type,
  from,
  initialTypes,
  route,
  onRoute,
  sending: creating,
  error,
  onType,
  onClose,
  onSubmit,
  onBlank,
  onImport,
  onImported,
}: {
  type: string;
  from?: DOMRect;
  initialTypes?: readonly AvailableProjectType[];
  route: RouteChoices;
  onRoute: (value: RouteChoices) => void;
  sending: boolean;
  error?: string;
  onType: (type: string) => void;
  onClose: () => void;
  onSubmit: (message: FirstMessage, clearDraft: () => void) => void;
  onBlank: (type: string) => void;
  onImport: () => void;
  onImported: (project: ProjectState) => void;
}) {
  const { types, failed, retry } = usePluginProjectTypes();
  const { genre, rendering, engine } = route;
  const gameRoute = type === gameRoutes.projectType;
  const generationEngine: GenerationEngine = engine === "Godot 4" ? "godot" : engine === "WebGL" ? "webgl" : "route";
  const generation = useRouteGeneration(gameRoute, route, generationEngine, onImported, onSubmit, creating);
  const sending = creating || generation.pending;
  const viewingRun = gameRoute && !!generation.run;
  const godot = gameRoute && (generation.run ? generation.run.engine === "godot" : generationEngine === "godot");
  const creationType = godot ? "ohmygame/godot:godot-game" : gameRoute ? "web-game" : type;
  const targetEngine = generation.run?.route?.targetEngine ?? (viewingRun ? "Three.js" : engine);
  const reference = (viewingRun ? !!generation.run?.route : generationEngine === "route") && targetEngine !== "Three.js";
  const pluginTypes = types ?? initialTypes ?? [];
  const needsType =
    !isAppProjectType(type) &&
    !types?.some((option) => option.id === type);
  const canImport = !!window.ohMyGameDesktop?.selectProjectDirectory;
  const name = projectTypeChoiceLabel(type, pluginTypes);
  useGrowFrom(from);
  return (
    <Dialog
      open
      size="lg"
      className="new-game-dialog"
      onClose={() => { if (!sending) onClose(); }}
      title={name}
      description={gameRoute ? t(reference ? "gameFactory.reference" : "gameFactory.description", {engine: targetEngine}) : typeHint(type, pluginTypes)}
      media={<TypeArt type={type} pluginTypes={pluginTypes} />}
      footer={
        <>
          <Button
            variant="ghost"
            size="sm"
            icon={<FilePlus size="sm" />}
            disabled={sending || needsType}
            onClick={() => onBlank(creationType)}
          >
            {t("home.startBlank")}
          </Button>
          {canImport ? (
            <Button
              variant="ghost"
              size="sm"
              icon={<FolderOpen size="sm" />}
              disabled={sending}
              onClick={onImport}
            >
              {t("home.importFolder")}
            </Button>
          ) : null}
          {gameRoute && generation.actions}
        </>
      }
    >
      <div
        className="new-game-types"
        role="radiogroup"
        aria-label={t("newGame.types")}
      >
        {[...CORE_CREATION_TYPES, ...pluginTypes.map((option) => option.id)].map(
          (value) => (
            <button
              key={value}
              type="button"
              role="radio"
              aria-checked={value === type}
              className="new-game-type"
              disabled={sending}
              onClick={() => onType(value)}
            >
              <TypeGlyph type={value} pluginTypes={pluginTypes} />
              <span>{projectTypeChoiceLabel(value, pluginTypes)}</span>
            </button>
          ),
        )}
      </div>
      {gameRoute && !viewingRun ? (
        <div className="new-game-route-fields">
          <Field label={t("newGame.route.genre")}>
            {({ id }) => <Select<GameRoutePreset> id={id} label={t("newGame.route.genre")} value={genre}
              disabled={sending} options={gameRoutePresets.map((value) => ({
                value, label: gameRoutes.presets[value].labels[language],
              }))} onChange={(value) => { onRoute(routeDefaults(value)); }} />}
          </Field>
          <Field label={t("newGame.route.rendering")}>
            {({ id }) => <Select<string> id={id} label={t("newGame.route.rendering")} value={rendering}
              disabled={sending} options={gameRoutes.renderingModes.map((value) => ({ value, label: value }))}
              onChange={(value) => { onRoute({ ...route, rendering: value, engine: generationEngine === "route" ? engine : "Three.js" }); }} />}
          </Field>
          <Field label={t("newGame.route.engine")}
            hint={reference && rendering === "3D" && !["Three.js","Babylon.js","React Three Fiber"].includes(engine)
              ? t("newGame.route.adapter") : undefined}>
            {({ id }) => <Select<string> id={id} label={t("newGame.route.engine")} value={engine}
              disabled={sending} options={[
                ...gameRoutes.engines.map((value) => ({ value, label: value })),
                ...(genre === "towerDefense" ? ["WebGL","Godot 4"].map((value) => ({
                  value, label: value, description: t("gameFactory.defaultTitle")
                })) : []),
              ]}
              onChange={(value) => onRoute({ ...route, engine: value,
                rendering: value === "WebGL" || value === "Godot 4" ? "3D" : rendering })} />}
          </Field>
        </div>
      ) : null}
      {gameRoute && generation.body}
      {(!gameRoute || generation.canStart) && (
        <ProjectPromptCreator
          key={gameRoute ? "game-route" : "home"}
          draftKey={gameRoute ? "game-route" : "home"}
          typePending={needsType}
          type={creationType}
          autoFocus
          placeholder={gameRoute ? t(reference || !generation.ready ? "gameFactory.requiredIdea" : "newGame.route.idea") : typePlaceholder(type)}
          routeStart={gameRoute ? {
            allowLocal: generation.ready && !reference,
            label: t(viewingRun ? "gameFactory.continue" : "gameFactory.start"),
          } : undefined}
          disabled={sending || (gameRoute && (generation.loading || (!generation.ready && generationEngine !== "route")))}
          onConnectModel={() => {
            onClose();
            window.location.hash = settingsHash("providers");
          }}
          onSubmit={gameRoute ? generation.start : onSubmit}
        />
      )}
      {needsType && types ? (
        <p className="home-notice" role="alert">
          {t("newGame.unavailableType")}
        </p>
      ) : null}
      {failed ? (
        <p className="home-notice" role="alert">
          {t("createDialog.pluginsFailed")}{" "}
          <Button size="sm" variant="ghost" onClick={retry}>
            {t("common.retry")}
          </Button>
        </p>
      ) : null}
      {error ? (
        <p className="home-notice" role="alert">
          {error}
        </p>
      ) : null}
    </Dialog>
  );
}

/** The dialog grows out of the card it was opened from; with reduced motion it only fades in. */
function useGrowFrom(from?: DOMRect): void {
  useLayoutEffect(() => {
    const panel = document.querySelector<HTMLElement>(".new-game-dialog");
    if (!panel || !from || typeof panel.animate !== "function") return;
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    const to = panel.getBoundingClientRect();
    if (!to.width || !to.height) return;
    const dx = from.left + from.width / 2 - (to.left + to.width / 2);
    const dy = from.top + from.height / 2 - (to.top + to.height / 2);
    panel.animate(
      [
        {
          transform: `translate(${dx}px, ${dy}px) scale(${from.width / to.width}, ${from.height / to.height})`,
          opacity: 0.4,
        },
        { transform: "none", opacity: 1 },
      ],
      { duration: 200, easing: "cubic-bezier(0.2, 0, 0, 1)" },
    );
  }, []);
}

/** A type's card on Home: its words on the left, its picture dissolving in on the right; it opens the dialog on that type. */
export function NewGameCard({
  type,
  pluginTypes,
}: {
  type: string;
  pluginTypes: readonly AvailableProjectType[];
}) {
  return (
    <button
      type="button"
      className="new-game-card"
      onClick={(event) => openNewGame({ type, from: event.currentTarget, initialTypes: pluginTypes })}
    >
      <TypeArt type={type} pluginTypes={pluginTypes} />
      <span className="new-game-card-copy">
        <TypeGlyph type={type} pluginTypes={pluginTypes} />
        <span className="new-game-card-name">
          {projectTypeChoiceLabel(type, pluginTypes)}
        </span>
        <span className="new-game-card-hint">
          {typeHint(type, pluginTypes)}
        </span>
      </span>
    </button>
  );
}

/**
 * A type's picture: the app's types have their own (project-type-images.ts),
 * a plugin's type shows the cover it gives, and one without gets the
 * picture for plugin types. Nothing shows while a cover loads, so it doesn't
 * swap pictures in front of the person.
 */
function TypeArt({
  type,
  pluginTypes,
}: {
  type: string;
  pluginTypes: readonly AvailableProjectType[];
}) {
  const option = pluginTypes.find((item) => item.id === type);
  const cover = useProjectTypeCover(
    option?.cover ? type : undefined,
    option?.plugin?.revision,
  );
  const src = TYPE_IMAGES[type] ?? (option?.cover ? cover : PLUGIN_TYPE_IMAGE);
  return (
    <span className="new-game-art" aria-hidden="true">
      {src ? <img src={src} alt="" draggable={false} /> : null}
    </span>
  );
}

/** A plugin type's cover as an object URL while it's shown; nothing while it loads or when it can't. */
function useProjectTypeCover(
  type: string | undefined,
  revision: string | undefined,
): string | undefined {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    setUrl(undefined);
    if (!type) return;
    const controller = new AbortController();
    let made: string | undefined;
    readProjectTypeCover(type, controller.signal)
      .then((blob) => {
        if (!controller.signal.aborted)
          setUrl((made = URL.createObjectURL(blob)));
      })
      .catch(() => {});
    return () => {
      controller.abort();
      if (made) URL.revokeObjectURL(made);
    };
  }, [type, revision]);
  return url;
}

/** A type's small mark over its name: the app's line icon, the plugin's own icon, or the plug. */
function TypeGlyph({
  type,
  pluginTypes,
}: {
  type: string;
  pluginTypes: readonly AvailableProjectType[];
}) {
  if (isAppProjectType(type))
    return (
      <span className="new-game-glyph">
        <ProjectTypeIcon type={type} size={16} />
      </span>
    );
  const option = pluginTypes.find((item) => item.id === type);
  const plugin = option?.plugin;
  // A lone letter reads as noise this small, so a plugin without an icon gets the plug.
  return (
    <span className="new-game-glyph">
      {plugin?.icon ? (
        <PluginGlyph
          plugin={{
            id: plugin.id,
            icon: { type: "asset", path: plugin.icon },
            iconRevision: plugin.revision,
          }}
          size={16}
          name={option?.title ?? type}
        />
      ) : (
        <Plug size="md" />
      )}
    </span>
  );
}

function typeHint(
  type: string,
  pluginTypes: readonly AvailableProjectType[],
): string {
  return isAppProjectType(type)
    ? projectTypeDescription(type)
    : (pluginTypes.find((option) => option.id === type)?.description ?? "");
}

function typePlaceholder(type: string): string {
  return isAppProjectType(type)
    ? t(`newGame.placeholder.${type}`)
    : t("home.placeholder");
}
