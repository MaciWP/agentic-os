import {
  Activity,
  ArrowDown,
  ArrowUp,
  ArrowUpRight,
  Bold,
  BookOpen,
  CalendarDays,
  Check,
  ChevronRight,
  CircleCheck,
  CircleX,
  CodeXml,
  Coffee,
  Coins,
  Columns3,
  Compass,
  Copy,
  Cpu,
  Ellipsis,
  ExternalLink,
  Flag,
  Folder,
  Gauge,
  GitBranch,
  GitPullRequest,
  GripVertical,
  HeartPulse,
  House,
  Images,
  Info,
  Italic,
  LayoutDashboard,
  LayoutGrid,
  LayoutPanelLeft,
  Link2,
  List,
  LoaderCircle,
  type LucideIcon,
  Mail,
  Maximize2,
  MessageCircleQuestionMark,
  Mic,
  Minimize2,
  Minus,
  MonitorCheck,
  Package,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  Play,
  Plus,
  Receipt,
  RefreshCw,
  Route,
  ScrollText,
  Search,
  Square,
  SquareTerminal,
  Stethoscope,
  Target,
  Terminal,
  Ticket,
  Trash2,
  TriangleAlert,
  Undo2,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";

// Lucide line icons under the app's own names, so callers never import the library directly.
// Always beside a visible label or inside a button that carries its own name, so every icon
// is hidden from assistive tech.
const ICONS = {
  home: House,
  today: CalendarDays,
  folder: Folder,
  deck: LayoutDashboard,
  agents: Activity,
  usage: Coins,
  system: Gauge,
  awake: Coffee,
  screen: MonitorCheck,
  ticket: Ticket,
  book: BookOpen,
  maximize: Maximize2,
  restore: Minimize2,
  external: ExternalLink,
  close: X,
  pencil: Pencil,
  stop: Square,
  play: Play,
  logs: ScrollText,
  output: SquareTerminal,
  terminal: Terminal,
  search: Search,
  pr: GitPullRequest,
  git: GitBranch,
  code: CodeXml,
  columns: Columns3,
  grid: LayoutGrid,
  main: LayoutPanelLeft,
  plus: Plus,
  chevron: ChevronRight,
  link: ArrowUpRight,
  railOpen: PanelLeftOpen,
  railClose: PanelLeftClose,
  doctor: Stethoscope,
  refresh: RefreshCw,
  trash: Trash2,
  warning: TriangleAlert,
  check: Check,
  copy: Copy,
  more: Ellipsis,
  // A terminal's phase (web/features/terminals/panel.tsx).
  spinner: LoaderCircle,
  question: MessageCircleQuestionMark,
  done: CircleCheck,
  minus: Minus,
  undo: Undo2,
  up: ArrowUp,
  down: ArrowDown,
  images: Images,
  mic: Mic,
  sound: Volume2,
  muted: VolumeX,
  receipt: Receipt,
  cpu: Cpu,
  compass: Compass,
  route: Route,
  heart: HeartPulse,
  package: Package,
  info: Info,
  bad: CircleX,
  goal: Target,
  // Home's task rows.
  flag: Flag,
  mail: Mail,
  // A note's format bar and its handle (canvas-note.tsx).
  bold: Bold,
  italic: Italic,
  list: List,
  hyperlink: Link2,
  grip: GripVertical,
} satisfies Record<string, LucideIcon>;

export type IconName = keyof typeof ICONS;

// `filled`: drawn solid, like a set priority flag; stop and play always are.
export function Icon({
  name,
  size = 16,
  stroke = 1.75,
  filled = name === "stop" || name === "play",
  className,
}: {
  name: IconName;
  size?: number;
  stroke?: number;
  filled?: boolean;
  className?: string;
}) {
  const Glyph = ICONS[name];
  return (
    <Glyph
      size={size}
      strokeWidth={stroke}
      fill={filled ? "currentColor" : "none"}
      className={className}
      aria-hidden
      focusable="false"
    />
  );
}
