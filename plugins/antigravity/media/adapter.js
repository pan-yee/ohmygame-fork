// Sandboxed QuickJS media adapter for Antigravity Image (Nano Banana 2).
// Communicates strictly with this plugin's loopback HTTP bridge on 127.0.0.1:43199.
const BRIDGE = "http://127.0.0.1:43199";

async function readError(response) {
  try {
    const data = await response.json();
    if (typeof data?.error === "string" && data.error.trim()) return data.error.trim();
  } catch {
    // Fall back to plain text below.
  }
  try {
    const text = (await response.text()).trim();
    if (text) return text.slice(0, 500);
  } catch {
    // Ignore body read failures.
  }
  return `Antigravity image bridge returned HTTP ${response.status}`;
}

export default {
  image: {
    async start(input, host) {
      let response;
      try {
        response = await host.fetch(`${BRIDGE}/jobs`, {
          method: "POST",
          json: {
            prompt: input.prompt,
            ...(input.aspectRatio ? { aspectRatio: input.aspectRatio } : {}),
            ...(input.transparentBackground ? { transparentBackground: true } : {}),
            ...(Array.isArray(input.references) && input.references.length
              ? { references: input.references }
              : {}),
          },
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return {
          error: `Antigravity image bridge is not running (${message}). Make sure the Antigravity plugin is enabled in every project and granted app session access.`,
        };
      }
      if (!response.ok) return { error: await readError(response) };
      const body = await response.json();
      if (typeof body?.jobId !== "string" || !body.jobId) {
        return { error: "Antigravity image bridge returned no job ID" };
      }
      return { task: { jobId: body.jobId }, retryAfter: 2 };
    },

    async check(task, host) {
      const jobId = typeof task?.jobId === "string" ? task.jobId : "";
      if (!jobId) return { error: "Invalid Antigravity image task" };
      const response = await host.fetch(`${BRIDGE}/jobs/${encodeURIComponent(jobId)}`, {
        method: "GET",
      });
      if (!response.ok) return { error: await readError(response) };
      const job = await response.json();
      if (job.status === "running") return { task, retryAfter: 2 };
      if (job.status === "succeeded") {
        return {
          outputs: [{ url: `${BRIDGE}/jobs/${encodeURIComponent(jobId)}/image` }],
        };
      }
      return {
        error:
          typeof job.error === "string" && job.error.trim()
            ? job.error.trim()
            : "Antigravity image generation failed",
      };
    },

    async cancel(task, host) {
      const jobId = typeof task?.jobId === "string" ? task.jobId : "";
      if (!jobId) return;
      try {
        await host.fetch(`${BRIDGE}/jobs/${encodeURIComponent(jobId)}`, {
          method: "DELETE",
        });
      } catch {
        // Best-effort cancellation.
      }
    },
  },
};
