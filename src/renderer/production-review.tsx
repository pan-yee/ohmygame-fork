import { useEffect, useState } from "react";
import { getWorkspaceAsset, request } from "./api.js";
import { Button, Dialog } from "./ui/index.js";
import { t } from "./i18n.js";

type Review = {
  status: "ready" | "approved" | "blocked" | "unmanaged";
  reason?: string;
  reviewSha256?: string;
  buildId?: string;
  views?: { width: number; height: number; p95: number; cases: number; canvasCoverage?: number }[];
};

export function ProductionReview({
  projectId,
  onAskAgent,
}: {
  projectId: string;
  onAskAgent?: (prompt: string) => void;
}) {
  const url = "/projects/" + encodeURIComponent(projectId) + "/production";
  const [enabled, setEnabled] = useState(false);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [review, setReview] = useState<Review>();
  const [media, setMedia] = useState<string[]>([]);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    request<{ enabled: boolean }>(url + "/enabled")
      .then((r) => {
        if (active) setEnabled(r.enabled);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [url]);
  useEffect(() => {
    if (!open || !review?.reviewSha256) return;
    const controller = new AbortController();
    const urls: string[] = [];
    Promise.all(
      ["overview.png", "closeup.png", "phone.png", "gameplay.mp4"].map((file) =>
        getWorkspaceAsset(projectId, "review/" + file, controller.signal),
      ),
    )
      .then((blobs) => {
        if (controller.signal.aborted) return;
        for (const blob of blobs) urls.push(URL.createObjectURL(blob));
        setMedia(urls);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      });
    return () => {
      controller.abort();
      urls.forEach((u) => URL.revokeObjectURL(u));
    };
  }, [open, review, projectId]);
  async function load(approve = false) {
    setOpen(true);
    setBusy(true);
    setMedia([]);
    setError("");
    setReview(undefined);
    try {
      setReview(
        await request<Review>(
          url + (approve ? "/approve" : ""),
          approve ? { method: "POST", body: JSON.stringify({ score: 10, digest: review?.reviewSha256 }) } : {},
        ),
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  if (!enabled) return null;
  return (
    <>
      <Button size="sm" variant="ghost" onClick={() => void load()}>
        {t("production.title")}
      </Button>
      <Dialog
        open={open}
        onClose={() => {
          if (!busy) setOpen(false);
        }}
        title={t("production.title")}
        size="lg"
        description={review?.status === "approved" ? t("production.approved") : t("production.help")}
        footer={
          <>
            <Button disabled={busy} onClick={() => void load()}>
              {t("production.refresh")}
            </Button>
            {review?.status === "ready" && (
              <Button variant="primary" disabled={busy || media.length !== 4} onClick={() => void load(true)}>
                {t("production.approve")}
              </Button>
            )}
            {review?.status === "approved" && onAskAgent && (
              <Button
                variant="primary"
                onClick={() => {
                  setOpen(false);
                  onAskAgent(
                    "Run check_first_level with expansionBuildId " +
                      review.buildId +
                      ". Only after approved-for-expansion, plan the next level using the reviewed baseline. Preserve level 01 and its evidence.",
                  );
                }}
              >
                {t("production.expand")}
              </Button>
            )}
          </>
        }
      >
        {busy && <p>{t("production.loading")}</p>}
        {(error || review?.reason) && <p role="alert">{error || review?.reason}</p>}
        {review?.buildId && (
          <p>
            {review.buildId} ·{" "}
            {review.views
              ?.map((v) => v.width + " × " + v.height + " · p95 " + v.p95.toFixed(1) + " ms")
              .join(" / ")}
          </p>
        )}
        {review?.views?.some((v) => v.canvasCoverage && v.canvasCoverage < 0.4) && (
          <p role="alert">{t("production.coverage")}</p>
        )}
        {media.length === 4 && (
          <div
            style={{
              display: "grid",
              gap: "var(--space-2)",
              gridTemplateColumns: "2fr 2fr 1fr",
              alignItems: "center",
            }}
          >
            {media.slice(0, 3).map((src, i) => (
              <img
                key={src}
                src={src}
                width="100%"
                style={{
                  maxHeight: "24vh",
                  objectFit: "contain",
                  gridRow: i === 2 ? "1 / 3" : "1",
                  gridColumn: i + 1,
                }}
                alt={t("production.title") + " " + (i + 1)}
              />
            ))}
            <video controls width="100%" style={{ gridColumn: "1 / 3", maxHeight: "29vh" }} src={media[3]} />
          </div>
        )}
      </Dialog>
    </>
  );
}
