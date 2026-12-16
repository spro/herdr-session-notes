// The file-handling tests never render a view. Stub Herdr's native modules
// so Node can load the real editor class and control the timing of disk I/O.
export async function resolve(name, context, next) {
  if (["herdr", "gpui-kit", "gpui-base"].includes(name)) {
    return { shortCircuit: true, url: new URL("./native.mjs", import.meta.url).href };
  }
  return next(name, context);
}
