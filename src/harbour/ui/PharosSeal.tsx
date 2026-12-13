/**
 * The square indigo Pharos seal (Phase 4, One Press Materiality): the press's chop beside the wordmark and on the
 * Pharos's own record. A carved square stamp, never red (the Rule of One Scarlet keeps scarlet for alarms): an ink rim,
 * a paper hairline, an ink field and the three-stage Pharos (square base, octagonal middle, lantern) cut out of it.
 * One even-odd path on a 14-unit grid, so the 14 px stamp lands on whole pixels and the paper shows through the cuts;
 * it prints in --seal (harbour-ui.css), indigo by day and a dim indigo at night. Decorative: the words say PharosVille.
 */
const SEAL_PATH = "M0 0H14V14H0Z M1 1V13H13V1Z M2 2H12V12H2Z M4 11H10V8H9V6H8V3H6V6H5V8H4Z";

export function PharosSeal({ size = 14, className = "" }: { size?: 14 | 18; className?: string }) {
  return (
    <svg className={`hb-seal ${className}`.trim()} viewBox="0 0 14 14" width={size} height={size} aria-hidden="true" focusable="false"
      shapeRendering={size === 14 ? "crispEdges" : "geometricPrecision"}>
      <path d={SEAL_PATH} fill="currentColor" fillRule="evenodd" />
    </svg>
  );
}
