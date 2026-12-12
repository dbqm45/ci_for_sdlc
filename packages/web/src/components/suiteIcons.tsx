// The suite's icons (Q2 of the suite redesign): the shapes of design/icons/*.svg in the pinned copy, drawn inline so
// they take the text colour. test/statusPill.test.ts compares them with the copy, so a change there shows up here.
export const SUITE_ICON_SHAPES = {
  ok: ['m5 12.5 4.5 4.5L19 7.5'],
  progress: ['M21 12a9 9 0 1 1-3-6.7'],
  waiting: ['circle:12,12,8.5', 'M12 7.5V12l3 2'],
  problem: ['M12 3.5 2.5 20h19z', 'M12 10v4.5M12 17.5h.01'],
  neutral: ['M6 12h12'],
  menu: ['M4 7h16M4 12h16M4 17h16'],
} as const;

export type SuiteIconName = keyof typeof SUITE_ICON_SHAPES;

export function SuiteIcon({ name, size = 14 }: { name: SuiteIconName; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {SUITE_ICON_SHAPES[name].map((shape) => {
        if (shape.startsWith('circle:')) {
          const [cx, cy, r] = shape.slice('circle:'.length).split(',');
          return <circle key={shape} cx={cx} cy={cy} r={r} />;
        }
        return <path key={shape} d={shape} />;
      })}
    </svg>
  );
}
