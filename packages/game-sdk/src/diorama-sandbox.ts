import {
  adventureCameraDistance,
  DioramaAdventureController,
  type AdventureHudSnapshot,
  type AdventurePosition,
  type AdventureTrigger,
} from "./diorama-adventure.js";
import { TowerDefenseEngine, type ProjectileShot, type TdCard, type TdPhase, type TowerDefenseConfig } from "./tower-defense.js";

export type SandboxPhase = "explore" | "defense" | "victory" | "defeat";
export type CameraViewMode = "follow" | "tactical";
export interface SandboxExploreConfig {
  targets: readonly AdventureTrigger[];
  goal?: AdventureTrigger;
}
export type DioramaSandboxConfig =
  | { mode: "explore"; explore: SandboxExploreConfig }
  | { mode: "defense"; defense: TowerDefenseConfig }
  | { mode: "hybrid"; explore: SandboxExploreConfig; defense: TowerDefenseConfig; completionGold?: number };

export interface SandboxFrameResult {
  phase: SandboxPhase;
  cameraMode: CameraViewMode;
  exploreHud?: AdventureHudSnapshot;
  shots: ProjectileShot[];
  waveCleared: boolean;
  gold: number;
  baseHp: number;
  waveNumber: number;
  defensePhase?: TdPhase;
  cardChoices: readonly TdCard[];
}

export class DioramaSandboxCoordinator {
  readonly mode: DioramaSandboxConfig["mode"];
  readonly adventure?: DioramaAdventureController;
  readonly td?: TowerDefenseEngine;
  #phase: SandboxPhase;
  #cameraMode: CameraViewMode;
  #completionGold = 0;
  #completionHandled = false;

  constructor(config: DioramaSandboxConfig) {
    this.mode = config.mode;
    this.#phase = config.mode === "defense" ? "defense" : "explore";
    this.#cameraMode = this.#phase === "defense" ? "tactical" : "follow";
    if (config.mode !== "defense")
      this.adventure = new DioramaAdventureController(config.explore.targets, config.explore.goal);
    if (config.mode !== "explore") this.td = new TowerDefenseEngine(config.defense);
    if (config.mode === "hybrid") {
      const gold = config.completionGold ?? 0;
      if (!Number.isSafeInteger(gold) || gold < 0) throw new RangeError("Completion gold must be a nonnegative integer.");
      this.#completionGold = gold;
    }
  }

  get phase(): SandboxPhase { return this.#phase; }
  get cameraMode(): CameraViewMode { return this.#cameraMode; }

  /** Enter defense preparation or return to exploration between waves. */
  switchPhase(next: "explore" | "defense"): boolean {
    if (this.mode !== "hybrid" || this.#terminal() || this.td?.phase === "wave" || this.#phase === next) return false;
    this.#phase = next;
    this.#cameraMode = next === "explore" ? "follow" : "tactical";
    return true;
  }

  toggleCameraMode(): CameraViewMode {
    this.#cameraMode = this.#cameraMode === "follow" ? "tactical" : "follow";
    return this.#cameraMode;
  }

  startNextWave(): boolean {
    return this.#phase === "defense" && (this.td?.startNextWave() ?? false);
  }

  buildTower(slotId: string, towerId: string): boolean {
    return this.#phase === "defense" && (this.td?.buildTower(slotId, towerId) ?? false);
  }

  chooseCard(id: string): boolean {
    return !this.#terminal() && (this.td?.chooseCard(id) ?? false);
  }

  step(dt: number, player?: AdventurePosition, mount?: AdventurePosition): SandboxFrameResult {
    if (!Number.isFinite(dt) || dt < 0) throw new RangeError("Delta time must be finite and nonnegative.");
    let exploreHud: AdventureHudSnapshot | undefined;
    const wasDefending = this.#phase === "defense";
    if (!this.#terminal() && player && this.adventure) {
      exploreHud = this.adventure.update(player, mount);
      if (exploreHud.completed && !this.#completionHandled) {
        this.#completionHandled = true;
        if (this.mode === "explore") this.#phase = "victory";
        else {
          this.td?.grantGold(this.#completionGold);
          this.switchPhase("defense");
        }
      }
    }
    const combat = wasDefending ? this.td?.step(dt) : undefined;
    if (combat?.gameOver) this.#phase = "defeat";
    else if (this.td?.isAllWavesCleared()) this.#phase = "victory";
    else if (combat?.waveCleared) this.switchPhase("explore");
    return {
      phase: this.#phase,
      cameraMode: this.#cameraMode,
      exploreHud,
      shots: combat?.shots ?? [],
      waveCleared: combat?.waveCleared ?? false,
      gold: this.td?.gold ?? 0,
      baseHp: this.td?.baseHp ?? 0,
      waveNumber: this.td?.getCurrentWaveNumber() ?? 0,
      defensePhase: this.td?.phase,
      cardChoices: this.td?.cardChoices ?? [],
    };
  }

  #terminal(): boolean { return this.#phase === "victory" || this.#phase === "defeat"; }
}

export interface DioramaCameraPose {
  position: AdventurePosition;
  focus: AdventurePosition;
}

/** Blend both poses over time and resolve obstacles against the actual interpolated arm. */
export class DioramaCameraRig {
  #tacticalWeight = 0;

  step(mode: CameraViewMode, dt: number, follow: DioramaCameraPose, tactical: DioramaCameraPose,
    nearestHit?: (focus: AdventurePosition, desiredPosition: AdventurePosition) => number | undefined): DioramaCameraPose {
    if (!Number.isFinite(dt) || dt < 0) throw new RangeError("Delta time must be finite and nonnegative.");
    const change = (mode === "tactical" ? dt : -dt) / 0.3;
    this.#tacticalWeight = Math.min(1, Math.max(0, this.#tacticalWeight + change));
    const t = this.#tacticalWeight ** 2 * (3 - 2 * this.#tacticalWeight);
    const focus = blendPoint(follow.focus, tactical.focus, t);
    const desired = blendPoint(follow.position, tactical.position, t);
    const length = Math.hypot(desired.x - focus.x, desired.y - focus.y, desired.z - focus.z);
    const hit = nearestHit?.(focus, desired);
    const distance = adventureCameraDistance(length, hit);
    return { focus, position: length > 0 ? blendPoint(focus, desired, distance / length) : desired };
  }
}

function blendPoint(a: AdventurePosition, b: AdventurePosition, t: number): AdventurePosition {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: a.z + (b.z - a.z) * t };
}
