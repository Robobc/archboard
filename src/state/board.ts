import { createContext, useContext } from "react";
import type { StepStatus } from "../api";
import type { SimResult, Tick } from "../sim/engine";

export type Mode = "design" | "simulate" | "deploy";

export interface Status {
  status: StepStatus;
  detail?: string;
}

export interface BoardState {
  mode: Mode;
  sim: SimResult | null;
  tick: Tick | null;
  deployed: Record<string, Status>;
  traced: Record<string, Status>;
  highlight: string[];
  failed: string[];
  toggleFailed: (id: string) => void;
}

export const BoardContext = createContext<BoardState>({
  mode: "design",
  sim: null,
  tick: null,
  deployed: {},
  traced: {},
  highlight: [],
  failed: [],
  toggleFailed: () => {},
});

export const useBoard = () => useContext(BoardContext);
