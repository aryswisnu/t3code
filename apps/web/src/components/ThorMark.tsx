import type { SVGProps } from "react";

export function ThorMark(props: SVGProps<SVGSVGElement>) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      {...props}
    >
      <rect x="6" y="2" width="12" height="10" rx="1" />
      <path d="M6 4H3v6h3M18 4h3v6h-3" />
      <path d="M12 12v6.5" />
      <circle cx="12" cy="20.5" r="1.5" />
    </svg>
  );
}
