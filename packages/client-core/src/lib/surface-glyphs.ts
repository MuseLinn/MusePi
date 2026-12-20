import {
	Activity as ActivityNode,
	BookMarked as BookMarkedNode,
	BookOpen as BookOpenNode,
	BotMessageSquare as BotMessageSquareNode,
	Bot as BotNode,
	ChartPie as ChartPieNode,
	Compass as CompassNode,
	Folder as FolderNode,
	FolderOpen as FolderOpenNode,
	GitBranch as GitBranchNode,
	GitPullRequest as GitPullRequestNode,
	Globe as GlobeNode,
	type IconNode,
	Layers2 as Layers2Node,
	Layers as LayersNode,
	ListChecks as ListChecksNode,
	ListTodo as ListTodoNode,
	ListTree as ListTreeNode,
	MessageSquarePlus as MessageSquarePlusNode,
	MessageSquareText as MessageSquareTextNode,
	Sparkles as SparklesNode,
	WandSparkles as WandSparklesNode,
	Workflow as WorkflowNode,
} from "lucide";
import {
	BookOpen,
	Bot,
	ChartPie,
	Folder,
	GitBranch,
	Globe,
	Layers,
	ListChecks,
	ListTree,
	type LucideIcon,
	MessageSquarePlus,
	Sparkles,
} from "lucide-react";

/**
 * Lucide glyph for each built-in right-panel surface. The registry keeps the
 * oc-icon name for extension/fallback surfaces; tabs and the rail use this
 * stroke set so they can share state animations.
 */
const SURFACE_GLYPHS: Record<string, LucideIcon> = {
	context: ChartPie,
	files: Folder,
	artifacts: Layers,
	trajectory: ListTree,
	jobs: ListChecks,
	git: GitBranch,
	notes: BookOpen,
	browser: Globe,
	agents: Bot,
	widget: Sparkles,
};

const EXT_TAB_GLYPHS: Record<string, LucideIcon> = {
	"panel.tab.side-question": MessageSquarePlus,
};

export interface SurfaceMorphPair {
	idle: IconNode;
	hover: IconNode;
}

const SURFACE_MORPH_PAIRS: Record<string, SurfaceMorphPair> = {
	context: { idle: ChartPieNode, hover: ActivityNode },
	files: { idle: FolderNode, hover: FolderOpenNode },
	artifacts: { idle: LayersNode, hover: Layers2Node },
	trajectory: { idle: ListTreeNode, hover: WorkflowNode },
	jobs: { idle: ListChecksNode, hover: ListTodoNode },
	git: { idle: GitBranchNode, hover: GitPullRequestNode },
	notes: { idle: BookOpenNode, hover: BookMarkedNode },
	browser: { idle: GlobeNode, hover: CompassNode },
	agents: { idle: BotNode, hover: BotMessageSquareNode },
	widget: { idle: SparklesNode, hover: WandSparklesNode },
};

const EXT_TAB_MORPH_PAIRS: Record<string, SurfaceMorphPair> = {
	"panel.tab.side-question": { idle: MessageSquarePlusNode, hover: MessageSquareTextNode },
};

export function surfaceGlyph(id: string | null | undefined): LucideIcon | undefined {
	return id ? SURFACE_GLYPHS[id] : undefined;
}

export function extTabGlyph(slot: string | null | undefined): LucideIcon | undefined {
	return slot ? EXT_TAB_GLYPHS[slot] : undefined;
}

export function surfaceMorphPair(id: string | null | undefined): SurfaceMorphPair | undefined {
	return id ? SURFACE_MORPH_PAIRS[id] : undefined;
}

export function extTabMorphPair(slot: string | null | undefined): SurfaceMorphPair | undefined {
	return slot ? EXT_TAB_MORPH_PAIRS[slot] : undefined;
}
