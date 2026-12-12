export const factoryStages = [
  "spec",
  "tasks",
  "assets",
  "build",
  "qa",
  "package",
  "report",
] as const;
export type FactoryStage = (typeof factoryStages)[number];

export const factoryGenres = [
  "towerDefense",
  "miniatureWorld",
  "cardPuzzle",
  "actionRoguelike",
  "isometricStrategy",
] as const;
export type FactoryGenre = (typeof factoryGenres)[number];
export interface FactoryBrief {
  /** Absent on original camp runs. */
  route?: {
    genre: FactoryGenre;
    rendering: "2D" | "2.5D" | "3D";
    locale: "en" | "zh-CN";
    targetEngine?: string;
  };
  title: string;
  engine: "webgl" | "godot";
  seed: number;
  waves: number;
  retries: number;
}

export interface FactoryRun extends FactoryBrief {
  id: string;
  createdAt: string;
  status: "running" | "failed" | "blocked" | "interrupted" | "succeeded";
  stages: Partial<
    Record<
      FactoryStage,
      "running" | "failed" | "blocked" | "succeeded" | "cached"
    >
  >;
  error?: string;
  assets: { name: string; triangles: number; bytes: number; sha256: string }[];
  packagePath?: string;
}

export interface FactoryState {
  available: boolean;
  runs: FactoryRun[];
}
