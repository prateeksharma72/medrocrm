/**
 * The canvas the glass refracts.
 *
 * An abstract mesh — five wide colour fields blurred into each other — behind
 * every screen, because frosted panels only read as glass when there is
 * something behind them worth blurring. It ships as an SVG so it scales to any
 * viewport, themes with the app, and costs one small request.
 *
 * Fixed, inert and painted once: `-z-10` keeps it behind the shell without
 * entering the layout, and nothing here takes a pointer event.
 */
export function CanvasBackdrop() {
  return (
    <div aria-hidden className="pointer-events-none fixed inset-0 -z-10 overflow-hidden">
      {/* A faint grid gives the blur an edge to bend, so panels read as lenses. */}
      <div className="absolute inset-0 opacity-[0.04] [background-image:linear-gradient(to_right,rgb(15_23_42)_1px,transparent_1px),linear-gradient(to_bottom,rgb(15_23_42)_1px,transparent_1px)] [background-size:56px_56px]" />

      {/* Grain, so the large flat areas do not band. */}
      <div className="absolute inset-0 opacity-[0.035] mix-blend-overlay [background-image:url('data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22160%22%20height%3D%22160%22%3E%3Cfilter%20id%3D%22n%22%3E%3CfeTurbulence%20type%3D%22fractalNoise%22%20baseFrequency%3D%220.85%22%20numOctaves%3D%223%22%2F%3E%3C%2Ffilter%3E%3Crect%20width%3D%22160%22%20height%3D%22160%22%20filter%3D%22url(%23n)%22%2F%3E%3C%2Fsvg%3E')]" />
    </div>
  );
}
