/**
 * The square indigo Pharos seal (Phase 4, One Press Materiality): the press's chop beside the wordmark and on the
 * Pharos's own record. A carved square stamp, never red (the Rule of One Scarlet keeps scarlet for alarms): an ink rim
 * with worn (notched) corners, a paper hairline, an ink field and, cut out of it, the three-stage Pharos (square base,
 * octagonal middle, lantern) standing on its rock, its lantern flanked by the twin rays of the beam: the same tower,
 * rays and rock as the Postcard's hanko (postcard.ts), so the live chop and the printed one are one identity. One
 * even-odd path on a 14-unit grid with every cut a whole unit clear of the hairline, so the 14 px stamp lands on whole
 * pixels and the paper shows through the cuts; it prints in --seal (harbour-ui.css), indigo by day and dusk and a dim
 * indigo at night. Decorative: the words say PharosVille.
 */
const SEAL_PATH = "M1 0H13V1H14V13H13V14H1V13H0V1H1Z M1 1V13H13V1Z M2 2H12V12H2Z M3 11H11V10H10V8H9V6H8V4H6V6H5V8H4V10H3Z M3 4H5V5H3Z M9 4H11V5H9Z";

export function PharosSeal({ size = 14, className = "" }: { size?: 14 | 18; className?: string }) {
  return (
    <svg className={`hb-seal ${className}`.trim()} viewBox="0 0 14 14" width={size} height={size} aria-hidden="true" focusable="false"
      shapeRendering={size === 14 ? "crispEdges" : "geometricPrecision"}>
      <path d={SEAL_PATH} fill="currentColor" fillRule="evenodd" />
    </svg>
  );
}
