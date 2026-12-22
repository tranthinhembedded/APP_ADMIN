import { useId } from "react";

export function IconLogo({ size = 28 }: { size?: number }) {
  const id = useId();
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" fill="none" aria-hidden="true">
      <defs>
        <linearGradient id={id} x1="8" y1="6" x2="56" y2="58" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#a78bfa" />
          <stop offset="55%" stopColor="#7c6cff" />
          <stop offset="100%" stopColor="#38bdf8" />
        </linearGradient>
      </defs>
      <rect width="64" height="64" rx="16" fill={`url(#${id})`} fillOpacity="0.18" />
      <path
        d="M32 10L51 21V43L32 54L13 43V21L32 10Z"
        stroke={`url(#${id})`}
        strokeWidth="4"
        strokeLinejoin="round"
        fill="#0b0e17"
        fillOpacity="0.65"
      />
      <path d="M39 24.5A10.5 10.5 0 1 0 39 39.5" stroke="#eef2ff" strokeWidth="4.2" strokeLinecap="round" />
      <circle cx="42" cy="32" r="3.2" fill="#38bdf8" />
    </svg>
  );
}

const Svg = ({ d, size = 20 }: { d: string; size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={d} />
  </svg>
);

export const IconChat = ({ size = 21 }: { size?: number }) => (
  <Svg size={size} d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z" />
);
export const IconBell = ({ size = 21 }: { size?: number }) => (
  <Svg size={size} d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9M13.73 21a2 2 0 0 1-3.46 0" />
);
export const IconUser = ({ size = 21 }: { size?: number }) => (
  <Svg size={size} d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z" />
);
export const IconLink = ({ size = 20 }: { size?: number }) => (
  <Svg size={size} d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
);
export const IconBack = ({ size = 21 }: { size?: number }) => <Svg size={size} d="M15 18l-6-6 6-6" />;
export const IconSend = ({ size = 19 }: { size?: number }) => <Svg size={size} d="M22 2L11 13M22 2l-7 20-4-9-9-4 20-7z" />;
export const IconPaperclip = ({ size = 20 }: { size?: number }) => (
  <Svg size={size} d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48" />
);
export const IconSearch = ({ size = 18 }: { size?: number }) => <Svg size={size} d="M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16zM21 21l-4.35-4.35" />;
export const IconPin = ({ size = 18 }: { size?: number }) => <Svg size={size} d="M12 17v5M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16h14v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 1 1 0 0 0 1-1V4H7v1a1 1 0 0 0 1 1 1 1 0 0 1 1 1z" />;
export const IconPlus = ({ size = 20 }: { size?: number }) => <Svg size={size} d="M12 5v14M5 12h14" />;
export const IconClose = ({ size = 18 }: { size?: number }) => <Svg size={size} d="M18 6L6 18M6 6l12 12" />;
export const IconVideo = ({ size = 16 }: { size?: number }) => (
  <Svg size={size} d="M23 7l-7 5 7 5V7zM14 5H3a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2z" />
);
export const IconCheck = ({ size = 16 }: { size?: number }) => <Svg size={size} d="M20 6L9 17l-5-5" />;
export const IconFile = ({ size = 18 }: { size?: number }) => (
  <Svg size={size} d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zM14 2v6h6" />
);
export const IconHash = ({ size = 17 }: { size?: number }) => <Svg size={size} d="M4 9h16M4 15h16M10 3L8 21M16 3l-2 18" />;
