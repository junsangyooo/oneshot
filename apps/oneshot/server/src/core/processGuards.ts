type ProcessLike = {
  on(event: "unhandledRejection" | "uncaughtException", listener: (reason: unknown) => void): unknown;
};

/** Last line of defence: a bug in one room's handler (or a stray rejected
 * promise) is logged and the process keeps serving every other room. Without
 * these listeners Node exits on either event. */
export const installProcessGuards = (
  target: ProcessLike = process,
  log: (label: string, reason: unknown) => void = (label, reason) => console.error(label, reason),
): void => {
  target.on("unhandledRejection", (reason) => {
    log("[process] unhandledRejection", reason);
  });
  target.on("uncaughtException", (error) => {
    log("[process] uncaughtException", error);
  });
};
