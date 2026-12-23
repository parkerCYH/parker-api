export const MASK = "[已遮掉]";

export function maskQuoted(message: string): string {
  return maskSingleQuoted(maskBetween(maskBetween(message, "`"), '"'));
}

function maskBetween(text: string, quote: string): string {
  const first = text.indexOf(quote);
  if (first < 0) return text;
  const last = text.lastIndexOf(quote);
  return text.slice(0, first + 1) + MASK + (first === last ? "" : text.slice(last));
}

function maskSingleQuoted(text: string): string {
  const opening = /(?<![A-Za-z])'/.exec(text);
  if (!opening) return text;
  const start = opening.index + 1;
  const closings = [...text.slice(start).matchAll(/'(?![A-Za-z])/g)];
  const closing = closings.at(-1);
  return text.slice(0, start) + MASK + (closing ? text.slice(start + closing.index) : "");
}

function maskMessage(message: string): string {
  return maskQuoted(message.replace(/\nparams:[\s\S]*$/, ""));
}

export function describeError(error: Error): string {
  const { code, severity, table, column, constraint } = error as Error & Record<string, unknown>;
  if (typeof severity !== "string" || typeof code !== "string") return maskMessage(error.message);
  return Object.entries({ code, table, column, constraint })
    .filter(([, value]) => typeof value === "string" && value !== "")
    .map(([name, value]) => `${name}=${value}`)
    .join(" ");
}

export function stackFrames(error: Error) {
  const stack = error.stack ?? "";
  const messageAt = error.message ? stack.indexOf(error.message) : -1;
  const trace = messageAt < 0 ? stack : stack.slice(messageAt + error.message.length);

  return trace
    .split("\n")
    .flatMap((line) => {
      const frame = /^\s+at (?:(.+?) \()?([^()]+):(\d+):(\d+)\)?$/.exec(line);
      if (!frame) return [];
      const [, name, filename, lineno, colno] = frame;
      return [{ function: name ?? "<anonymous>", filename, lineno: Number(lineno), colno: Number(colno) }];
    })
    .reverse();
}

function causeChain(error: unknown) {
  const chain: Error[] = [];
  let current = error;
  while (current instanceof Error && chain.length < 5 && !chain.includes(current)) {
    chain.push(current);
    current = current.cause;
  }
  return chain;
}

export function exceptionChain(error: Error) {
  return causeChain(error)
    .reverse()
    .map((link) => ({
      type: link.constructor.name,
      value: describeError(link),
      stacktrace: { frames: stackFrames(link) },
    }));
}

function formatLink(link: Error, depth: number) {
  return [
    `${depth ? "cause: " : ""}${link.constructor.name}: ${describeError(link)}`,
    ...stackFrames(link).map((frame) => `    at ${frame.function} (${frame.filename}:${frame.lineno}:${frame.colno})`).reverse(),
  ].join("\n");
}

export function formatError(error: unknown): string {
  if (typeof error === "string") return maskMessage(error);
  if (!(error instanceof Error)) return MASK;
  return causeChain(error).map(formatLink).join("\n");
}

export function logAuthEvent(level: string, ...values: unknown[]) {
  const write = level === "error" ? console.error : console.warn;
  write(values.map(formatError).join("\n"));
}
