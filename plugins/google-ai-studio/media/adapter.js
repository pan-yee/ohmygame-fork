// Sandboxed QuickJS media adapter for Google AI Studio (Gemini Interactions API v1beta).
// Authentication is injected by OhMyGame via the x-goog-api-key header (`auth: true`);
// this script never sees the API key.

const API_BASE = "https://generativelanguage.googleapis.com/v1beta";
const INTERACTIONS_URL = `${API_BASE}/interactions`;
const API_REVISION_HEADER = { "Api-Revision": "2026-05-20" };

function extractError(body, status) {
  const msg = body?.error?.message || body?.message;
  if (typeof msg === "string" && msg.trim()) return msg.trim().slice(0, 800);
  if (typeof body?.status === "string" && body.status === "failed") {
    const detail = body?.error_message || body?.failure_reason;
    if (typeof detail === "string" && detail.trim()) return detail.trim().slice(0, 800);
    return "Google AI Studio generation failed";
  }
  return `Google AI Studio returned HTTP ${status}`;
}

async function readJson(response) {
  const text = await response.text();
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    return { message: text.slice(0, 500) };
  }
}

/** Extracts all content blocks of `kind` ("image" | "video" | "audio") from an Interaction REST response. */
function findMediaOutputs(body, kind) {
  const blocks = [];
  if (Array.isArray(body?.steps)) {
    for (const step of body.steps) {
      if (step?.type !== "model_output" || !Array.isArray(step.content)) continue;
      for (const item of step.content) {
        if (item?.type === kind && typeof item.data === "string" && item.data) {
          blocks.push({
            base64: item.data,
            ...(typeof item.mime_type === "string" ? { mediaType: item.mime_type } : {}),
            ...(typeof body.id === "string" ? { requestId: body.id } : {}),
          });
        } else if (item?.type === kind && typeof item.uri === "string" && item.uri.startsWith("https://")) {
          blocks.push({
            url: item.uri,
            auth: true,
            ...(typeof body.id === "string" ? { requestId: body.id } : {}),
          });
        }
      }
    }
  }
  // Fallback for responses exposing top-level `outputs`.
  if (!blocks.length && Array.isArray(body?.outputs)) {
    for (const item of body.outputs) {
      if (item?.type === kind && typeof item.data === "string" && item.data) {
        blocks.push({
          base64: item.data,
          ...(typeof item.mime_type === "string" ? { mediaType: item.mime_type } : {}),
          ...(typeof body.id === "string" ? { requestId: body.id } : {}),
        });
      }
    }
  }
  return blocks;
}

function handleInteractionResult(body, kind) {
  const status = typeof body?.status === "string" ? body.status : "";
  if (status === "in_progress" || status === "queued") {
    if (typeof body?.id === "string" && body.id) {
      return { task: { interactionId: body.id, kind }, retryAfter: 3 };
    }
  }
  if (status === "failed" || status === "cancelled") {
    return { error: extractError(body, 502) };
  }
  const outputs = findMediaOutputs(body, kind);
  if (outputs.length) return { outputs };
  return { error: `Google AI Studio returned no ${kind} output` };
}

async function pollInteraction(task, host) {
  const id = typeof task?.interactionId === "string" ? task.interactionId : "";
  const kind = typeof task?.kind === "string" ? task.kind : "image";
  if (!id) return { error: "Invalid Google AI Studio interaction task" };
  const response = await host.fetch(`${INTERACTIONS_URL}/${encodeURIComponent(id)}`, {
    method: "GET",
    auth: true,
    headers: API_REVISION_HEADER,
  });
  const body = await readJson(response);
  if (!response.ok) return { error: extractError(body, response.status) };
  return handleInteractionResult(body, kind);
}

/**
 * Starts a long-running generation. OhMyGame cuts plugin start requests at 60s, so the
 * request runs as a background interaction and is polled via `check`. If the API rejects
 * `background` for a model, the request is retried once in the original synchronous form.
 */
async function startLongRunning(host, json) {
  const send = (payload) =>
    host.fetch(INTERACTIONS_URL, {
      method: "POST",
      auth: true,
      headers: API_REVISION_HEADER,
      json: payload,
    });
  let response = await send({ ...json, background: true });
  let body = await readJson(response);
  if (!response.ok && response.status === 400 && /background/i.test(JSON.stringify(body))) {
    response = await send(json);
    body = await readJson(response);
  }
  return { response, body };
}

async function cancelInteraction(task, host) {
  const id = typeof task?.interactionId === "string" ? task.interactionId : "";
  if (!id) return;
  try {
    await host.fetch(`${INTERACTIONS_URL}/${encodeURIComponent(id)}/cancel`, {
      method: "POST",
      auth: true,
      headers: API_REVISION_HEADER,
    });
  } catch {
    // Best-effort cancellation.
  }
}

function normalizeImageSize(resolution) {
  if (!resolution) return undefined;
  if (resolution === "512") return "512px";
  return resolution;
}

function normalizeVideoResolution(resolution) {
  if (!resolution) return undefined;
  if (String(resolution).toLowerCase() === "4k") return "4k";
  return resolution;
}

function speedDescription(speed) {
  if (typeof speed !== "number" || speed === 0) return undefined;
  if (speed <= -30) return "very slow pace";
  if (speed < 0) return "slightly slower pace";
  if (speed >= 50) return "fast energetic pace";
  return "slightly faster pace";
}

export default {
  image: {
    async start(input, host) {
      const prompt = input.transparentBackground
        ? `${input.prompt}\nRender the subject cleanly isolated on a transparent background.`
        : input.prompt;
      const refs = Array.isArray(input.references) ? input.references : [];
      const content = refs.length
        ? [
            { type: "text", text: prompt },
            ...refs.map((ref) => ({
              type: "image",
              mime_type: ref.mediaType || "image/png",
              data: ref.base64,
            })),
          ]
        : prompt;

      const imageSize = normalizeImageSize(input.resolution);
      const supportsNativeTransparent = input.model === "gemini-nano-banana-3";
      const responseFormat = {
        type: "image",
        ...(input.aspectRatio ? { aspect_ratio: input.aspectRatio } : {}),
        ...(imageSize ? { image_size: imageSize } : {}),
        ...(input.transparentBackground && supportsNativeTransparent
          ? { background: "transparent", mime_type: "image/png" }
          : {}),
      };

      const response = await host.fetch(INTERACTIONS_URL, {
        method: "POST",
        auth: true,
        headers: API_REVISION_HEADER,
        json: {
          model: input.model,
          input: content,
          response_format: responseFormat,
        },
      });
      const body = await readJson(response);
      if (!response.ok) return { error: extractError(body, response.status) };
      return handleInteractionResult(body, "image");
    },

    async check(task, host) {
      return pollInteraction(task, host);
    },
  },

  video: {
    async start(input, host) {
      const refs = Array.isArray(input.references) ? input.references : [];
      const isFramePair = input.referenceMode === "frame" && refs.length >= 2;
      let duration = typeof input.duration === "number" ? Math.round(input.duration) : 10;
      // Gemini Omni Flash first/last frame interpolation supports 3s to 10s.
      if (isFramePair && duration > 10) duration = 10;
      if (duration < 3) duration = 3;
      if (duration > 15) duration = 15;

      const content = refs.length
        ? [
            ...refs.map((ref) => ({
              type: "image",
              mime_type: ref.mediaType || "image/png",
              data: ref.base64,
            })),
            { type: "text", text: input.prompt },
          ]
        : input.prompt;

      const videoResolution = normalizeVideoResolution(input.resolution);
      const responseFormat = {
        type: "video",
        ...(input.aspectRatio ? { aspect_ratio: input.aspectRatio } : {}),
        ...(videoResolution ? { resolution: videoResolution } : {}),
        duration: `${duration}s`,
      };

      const { response, body } = await startLongRunning(host, {
        model: input.model,
        input: content,
        response_format: responseFormat,
      });
      if (!response.ok) return { error: extractError(body, response.status) };
      return handleInteractionResult(body, "video");
    },

    async check(task, host) {
      return pollInteraction(task, host);
    },

    async cancel(task, host) {
      return cancelInteraction(task, host);
    },
  },

  audio: {
    async start(input, host) {
      const isMusic = input.kind === "music" || String(input.model || "").startsWith("lyria");
      if (isMusic) {
        const prompt = input.instrumental
          ? `${input.prompt} (instrumental only, no vocals)`
          : input.prompt;
        const responseFormat =
          input.format === "wav"
            ? { type: "audio", mime_type: "audio/wav" }
            : { type: "audio" };
        const { response, body } = await startLongRunning(host, {
          model: input.model,
          input: prompt,
          response_format: responseFormat,
        });
        if (!response.ok) return { error: extractError(body, response.status) };
        return handleInteractionResult(body, "audio");
      }

      // Gemini 3.8 TTS single-speaker synthesis via Interactions API (returns WAV).
      const voice = typeof input.voiceId === "string" && input.voiceId.trim() ? input.voiceId.trim() : "Kore";
      const styleParts = [];
      if (typeof input.style === "string" && input.style.trim()) styleParts.push(input.style.trim());
      const pace = speedDescription(input.speed);
      if (pace) styleParts.push(pace);

      const textPart = {
        type: "text",
        text: input.prompt,
        ...(styleParts.length
          ? { annotations: [{ type: "speech_metadata", style: styleParts.join(", ") }] }
          : {}),
      };

      const response = await host.fetch(INTERACTIONS_URL, {
        method: "POST",
        auth: true,
        headers: API_REVISION_HEADER,
        json: {
          model: input.model,
          input: [{ type: "user_input", content: [textPart] }],
          response_format: { type: "audio" },
          generation_config: {
            speech_config: [{ voice }],
          },
        },
      });
      const body = await readJson(response);
      if (!response.ok) return { error: extractError(body, response.status) };
      return handleInteractionResult(body, "audio");
    },

    async check(task, host) {
      return pollInteraction(task, host);
    },

    async cancel(task, host) {
      return cancelInteraction(task, host);
    },
  },
};
