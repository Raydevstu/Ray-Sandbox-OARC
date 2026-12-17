export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    try {
      const { ensureSchema } = await import("./lib/server/pg-client");
      await ensureSchema();
      console.log("[boot] schema ensured");
    } catch (e) {
      console.error("[boot] schema ensure failed:", e);
    }
  }
}
