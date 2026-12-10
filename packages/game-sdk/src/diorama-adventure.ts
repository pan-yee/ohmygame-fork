export interface AdventurePosition { x: number; y: number; z: number }

export interface AdventureTrigger extends AdventurePosition {
  id: string;
  label: string;
  radius: number;
}

export type AdventureMoveMode = "walking" | "mounted";

export interface AdventureHudSnapshot {
  mode: AdventureMoveMode;
  collectedCount: number;
  totalCount: number;
  newlyCollectedIds: string[];
  activeTargetLabel: string | null;
  distanceMeters: number;
  interaction: "mount" | "dismount" | null;
  completed: boolean;
}

function distance(a: AdventurePosition, b: AdventurePosition): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

/** Resolve the spring arm from its desired pose before smoothing recovery outward. */
export function adventureCameraDistance(desired: number, hit?: number, clearance = 0.35): number {
  return hit === undefined ? desired : Math.max(0, Math.min(desired, hit - clearance));
}

export class DioramaAdventureController {
  private mode: AdventureMoveMode = "walking";
  private readonly targets: AdventureTrigger[];
  private readonly goal?: AdventureTrigger;
  private readonly collected = new Set<string>();
  private completed = false;

  constructor(targets: readonly AdventureTrigger[], goal?: AdventureTrigger) {
    const triggers = goal ? [...targets, goal] : targets;
    if (new Set(triggers.map(({ id }) => id)).size !== triggers.length ||
      triggers.some(({ id, x, y, z, radius }) => !id || ![x, y, z, radius].every(Number.isFinite) || radius <= 0))
      throw new RangeError("Adventure triggers need unique IDs, finite positions and positive radii.");
    this.targets = targets.map(target => ({ ...target }));
    this.goal = goal && { ...goal };
  }

  getMode(): AdventureMoveMode { return this.mode; }

  toggleMount(canMount: boolean): AdventureMoveMode {
    if (!this.completed) {
      if (this.mode === "mounted") this.mode = "walking";
      else if (canMount) this.mode = "mounted";
    }
    return this.mode;
  }

  /** Pass the controlled actor's world position, including height. */
  update(position: AdventurePosition, mount?: AdventurePosition, mountRadius = 2.8): AdventureHudSnapshot {
    const newlyCollectedIds: string[] = [];
    for (const target of this.targets) {
      if (this.collected.has(target.id) || !(distance(position, target) <= target.radius)) continue;
      this.collected.add(target.id);
      newlyCollectedIds.push(target.id);
    }
    const next = this.targets.find(target => !this.collected.has(target.id)) ?? this.goal;
    if (!this.completed && this.collected.size === this.targets.length)
      this.completed = this.goal ? distance(position, this.goal) <= this.goal.radius : this.targets.length > 0;
    const activeTarget = this.completed ? undefined : next;
    return {
      mode: this.mode,
      collectedCount: this.collected.size,
      totalCount: this.targets.length,
      newlyCollectedIds,
      activeTargetLabel: activeTarget?.label ?? null,
      distanceMeters: activeTarget ? Math.round(distance(position, activeTarget)) : 0,
      interaction: this.completed ? null : this.mode === "mounted" ? "dismount" :
        mount && distance(position, mount) <= mountRadius ? "mount" : null,
      completed: this.completed,
    };
  }
}
