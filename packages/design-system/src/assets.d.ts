/** Vite resolves these to URLs; the design system ships the files alongside its JS. */
declare module '*.svg' {
  const url: string;
  export default url;
}
