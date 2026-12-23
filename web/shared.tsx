import type { ComponentProps, ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { Button } from "./components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "./components/ui/tooltip";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "./components/ui/dialog";

export function IconButton({
  label,
  icon: Icon,
  ...props
}: {
  label: string;
  icon: LucideIcon;
} & ComponentProps<"button">) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button type="button" size="icon-sm" variant="ghost" aria-label={label} {...props}>
          <Icon />
        </Button>
      </TooltipTrigger>
      <TooltipContent sideOffset={6}>{label}</TooltipContent>
    </Tooltip>
  );
}

export function Modal({
  title,
  description,
  close,
  children,
}: {
  title: string;
  description: string;
  close: () => void;
  children: ReactNode;
}) {
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent className="modal">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        {children}
      </DialogContent>
    </Dialog>
  );
}

export function Brand() {
  return (
    <div className="brand">
      <svg width="32" height="34" viewBox="0 0 34 36" fill="none" aria-hidden>
        <path
          d="m5 11 12-7 12 7v14l-12 7-12-7zM5 11l12 7 12-7M17 18v14"
          stroke="#9f85ff"
          strokeWidth="2.6"
          strokeLinejoin="round"
        />
        {[
          [5, 11],
          [17, 4],
          [29, 11],
          [29, 25],
          [17, 32],
          [5, 25],
          [17, 18],
        ].map(([x, y], i) => (
          <circle key={i} cx={x} cy={y} r={i === 6 ? 4.2 : 3.45} fill={i === 6 ? "#d5c7ff" : "#ab90ff"} />
        ))}
      </svg>
      <span>kg-next</span>
    </div>
  );
}

export function Constellation() {
  return (
    <svg className="constellation" viewBox="0 0 216 124" fill="none" aria-hidden>
      <defs>
        <radialGradient id="aura">
          <stop stopColor="#9168ff" stopOpacity=".42" />
          <stop offset="1" stopColor="#7249ff" stopOpacity="0" />
        </radialGradient>
        <linearGradient id="spark" x1=".1" y1="0" x2=".8" y2="1">
          <stop stopColor="#f1e7ff" />
          <stop offset=".45" stopColor="#c0a1ff" />
          <stop offset="1" stopColor="#8e65fc" />
        </linearGradient>
      </defs>
      <ellipse cx="108" cy="61" rx="99" ry="61" fill="url(#aura)" />
      <g stroke="#aa8aff" strokeWidth=".85" opacity=".46">
        <ellipse cx="108" cy="61" rx="71" ry="27" transform="rotate(-17 108 61)" />
        <ellipse cx="108" cy="61" rx="62" ry="34" transform="rotate(28 108 61)" opacity=".64" />
        <circle cx="108" cy="61" r="49" strokeDasharray="1 5" opacity=".8" />
      </g>
      <g fill="#c7aeff">
        {[
          [41, 78, 2.6],
          [76, 21, 2.1],
          [147, 97, 2.5],
          [176, 42, 2],
          [63, 87, 1.3],
          [32, 39, 1.2],
          [151, 31, 1.1],
          [188, 74, 1.3],
          [106, 110, 1],
        ].map(([x, y, r], i) => (
          <circle key={i} cx={x} cy={y} r={r} />
        ))}
      </g>
      <path
        d="M105 35C109 55 111 58 131 62Q135 63 131 64C111 68 109 71 105 91Q104 95 103 91C99 71 97 68 77 64Q73 63 77 62C97 58 99 55 103 35Q104 31 105 35Z"
        fill="url(#spark)"
      />
      <path
        d="M132 26Q133 38 144 39Q133 40 132 52Q131 40 120 39Q131 38 132 26M78 73Q79 81 87 82Q79 83 78 91Q77 83 69 82Q77 81 78 73"
        fill="#d8c6ff"
      />
    </svg>
  );
}
