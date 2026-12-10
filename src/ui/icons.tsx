import type { SVGProps } from "react";

type P = SVGProps<SVGSVGElement> & { size?: number };

const Svg = ({ size = 14, children, ...rest }: P) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.25} strokeLinecap="square" {...rest}>
    {children}
  </svg>
);

export const IPlay = (p: P) => (
  <Svg {...p}>
    <path d="M5 3.5v9l7-4.5z" fill="currentColor" stroke="none" />
  </Svg>
);
export const IPause = (p: P) => (
  <Svg {...p}>
    <path d="M5 3.5h2v9H5zM9 3.5h2v9H9z" fill="currentColor" stroke="none" />
  </Svg>
);
export const IStepBack = (p: P) => (
  <Svg {...p}>
    <path d="M4.5 4v8M12 4l-5 4 5 4z" />
  </Svg>
);
export const IStepFwd = (p: P) => (
  <Svg {...p}>
    <path d="M11.5 4v8M4 4l5 4-5 4z" />
  </Svg>
);
export const IToStart = (p: P) => (
  <Svg {...p}>
    <path d="M3.5 3.5v9M13 4l-4.5 4L13 12zM8.5 4 4 8l4.5 4z" />
  </Svg>
);
export const IToEnd = (p: P) => (
  <Svg {...p}>
    <path d="M12.5 3.5v9M3 4l4.5 4L3 12zM7.5 4 12 8l-4.5 4z" />
  </Svg>
);
export const ILoop = (p: P) => (
  <Svg {...p}>
    <path d="M3 7V5.5h9L10 3.5M13 9v1.5H4L6 12.5" />
  </Svg>
);
export const IUndo = (p: P) => (
  <Svg {...p}>
    <path d="M5.5 3 3 5.5 5.5 8M3 5.5h6.5a3.5 3.5 0 0 1 0 7H6" />
  </Svg>
);
export const IRedo = (p: P) => (
  <Svg {...p}>
    <path d="M10.5 3 13 5.5 10.5 8M13 5.5H6.5a3.5 3.5 0 0 0 0 7H10" />
  </Svg>
);
export const ICursor = (p: P) => (
  <Svg {...p}>
    <path d="M4 2.5v10l2.8-2.6 1.9 4.1 1.6-.7-1.9-4h3.6z" strokeLinejoin="round" />
  </Svg>
);
export const IBlade = (p: P) => (
  <Svg {...p}>
    <path d="M8 1.5v13M5 4.5l3-3 3 3" />
  </Svg>
);
export const IMagnet = (p: P) => (
  <Svg {...p}>
    <path d="M3.5 2.5v6a4.5 4.5 0 0 0 9 0v-6h-3v6a1.5 1.5 0 0 1-3 0v-6zM3.5 5h3M9.5 5h3" />
  </Svg>
);
export const ISplit = (p: P) => (
  <Svg {...p}>
    <path d="M8 2v12M2 5h4v6H2M14 5h-4v6h4" />
  </Svg>
);
export const IRipple = (p: P) => (
  <Svg {...p}>
    <path d="M2 5h4v6H2zM10 5h4v6h-4M6.5 8h3M8 6.5 9.5 8 8 9.5" />
  </Svg>
);
export const IFilm = (p: P) => (
  <Svg {...p}>
    <path d="M2.5 3h11v10h-11zM5 3v10M11 3v10M2.5 6H5M2.5 10H5M11 6h2.5M11 10h2.5" />
  </Svg>
);
export const IWave = (p: P) => (
  <Svg {...p}>
    <path d="M2 8h1M4.5 5v6M7 3v10M9.5 5.5v5M12 7v2M14 8h0" />
  </Svg>
);
export const IType = (p: P) => (
  <Svg {...p}>
    <path d="M3 4V3h10v1M8 3v10M6 13h4" />
  </Svg>
);
export const ISliders = (p: P) => (
  <Svg {...p}>
    <path d="M2 4.5h7M12 4.5h2M2 11.5h2M7 11.5h7M9 3v3h3V3zM4 10v3h3v-3z" />
  </Svg>
);
export const ILock = (p: P) => (
  <Svg {...p}>
    <path d="M4 7.5h8v6H4zM5.5 7.5V5a2.5 2.5 0 0 1 5 0v2.5" />
  </Svg>
);
export const ISearch = (p: P) => (
  <Svg {...p}>
    <path d="M7 2.5a4.5 4.5 0 1 1 0 9 4.5 4.5 0 0 1 0-9zM10.3 10.3 14 14" />
  </Svg>
);
export const IFit = (p: P) => (
  <Svg {...p}>
    <path d="M2 5V2h3M11 2h3v3M14 11v3h-3M5 14H2v-3M5.5 8h5" />
  </Svg>
);
export const IImport = (p: P) => (
  <Svg {...p}>
    <path d="M8 2v8M5 7l3 3 3-3M2.5 11v2.5h11V11" />
  </Svg>
);
export const IPlus = (p: P) => (
  <Svg {...p}>
    <path d="M8 3v10M3 8h10" />
  </Svg>
);
export const IExport = (p: P) => (
  <Svg {...p}>
    <path d="M8 10V2M5 5l3-3 3 3M2.5 11v2.5h11V11" />
  </Svg>
);
