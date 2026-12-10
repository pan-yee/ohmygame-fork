# @ohmygame/game-sdk

Browser SDK for games made with [OhMyGame](https://github.com/WhiteTowerAI/ohmygame):
OhMyGame account sign-in, cloud saves, leaderboards, and multiplayer rooms.

```sh
npm install @ohmygame/game-sdk
```

## What it does

- **Sign-in**: OhMyGame accounts, and a guest until the player signs in (`game.auth`)
- **Cloud saves**: kept in the browser first, synced to the game service (`game.storage`)
- **Leaderboards**: a best score per player and board, public for signed-in players (`game.leaderboard`)
- **Multiplayer rooms** (`@ohmygame/game-sdk/multiplayer`): invite codes, quick play and
  reconnect; built-in or custom rules (`@ohmygame/game-sdk/game`); room messages for
  emotes and chat (`emit`, not saved); smooth drawing of other players (`Smoother`)

## Usage

`init()` reads the game's `manifest.json` (beside the page by default), which
OhMyGame writes when it sets up or publishes a game. Every feature starts from what
it returns.

```ts
import { init, isOhMyGameError } from "@ohmygame/game-sdk";

const game = await init();

// Saves stay in this browser, and sync to the game service when the game has one.
await game.storage.set("progress", { level: 3 });

// Leaderboards need the game service.
if (game.leaderboard.available) await game.leaderboard.submit("high-score", 1200);

// Sign-in is available in games published to OhMyGame.
if (game.auth.available && !game.auth.player) await game.auth.signIn();
```

Multiplayer lives in its own entry, so a single-player game carries no room client:

```ts
import { init } from "@ohmygame/game-sdk";
import { createMultiplayerClient } from "@ohmygame/game-sdk/multiplayer";

const game = await init();
const client = createMultiplayerClient(game, {
  onSnapshot: (snapshot) => render(snapshot),
  onMessage: (from, message) => showEmote(from, message), // another player's emit()
  onError: (error) => showError(error),
});
await client.createRoom();

// A one-off message to the room's other players, in any kind of room.
client.emit({ emote: "wave" });
```

Pass `allowLocalhost: true` to `init()` only for local playtests, never in a
published game. Every SDK error is an `OhMyGameError` whose `code` stays stable
while messages may change.

## Entries

| Import                           | Contents                                               |
| -------------------------------- | ------------------------------------------------------ |
| `@ohmygame/game-sdk`                  | `init`, saves, leaderboards, sign-in, errors           |
| `@ohmygame/game-sdk/multiplayer`      | `createMultiplayerClient`, the room client, `Smoother` |
| `@ohmygame/game-sdk/game`             | `defineGame` and `defineRealtimeGame` for rules        |
| `@ohmygame/game-sdk/protocol`         | Multiplayer manifest and room protocol types           |
| `@ohmygame/game-sdk/account-protocol` | Account settings and player types                      |
| `@ohmygame/game-sdk/cloud-protocol`   | Save and leaderboard limits and types                  |
| `@ohmygame/game-sdk/rules`            | The rules runtime the game service runs                |
| `@ohmygame/game-sdk/host`             | Rules run in the room host's browser                   |
| `@ohmygame/game-sdk/testing`          | `simulateRoom`, to test a game's rules in memory       |

See the repository's [multiplayer](https://github.com/WhiteTowerAI/ohmygame/blob/main/docs/multiplayer.md),
[cloud saves](https://github.com/WhiteTowerAI/ohmygame/blob/main/docs/cloud-saves.md),
and [game sign-in](https://github.com/WhiteTowerAI/ohmygame/blob/main/docs/game-sign-in.md)
guides for details. Coding agents should read [AGENT_GUIDE.md](AGENT_GUIDE.md):
the rules, modes, limits and checklist for writing a game with this SDK.

## Diorama adventure utilities

`DioramaAdventureController` tracks spherical collectible and portal triggers.
Pass the controlled actor's world position to `update` each simulation tick.
Use `newlyCollectedIds` for one-time effects and the snapshot's `interaction`
value to decide whether the mount input can attach the actor. For a portal
goal, completion requires both collecting every target and entering the
portal. The game owns movement, mounted actor attachment and HUD localization.

`adventureCameraDistance(desired, hit, clearance)` clamps the spring-arm
length using the nearest collision distance from the game's raycast. Apply
inward corrections immediately and smooth outward movement while checking
the arm each frame.

## Tower defense

Import `TowerDefenseEngine` from the package or install the bundled
`src/ohmygame/client.js` in an OhMyGame game with
`game_sdk_setup({ gameplayOnly: true })`. The simulation runs offline.
Define the route, legal slots, tower tiers, waves and optional card offers
in content data. Call `step(dt)` with elapsed seconds. Map emitted shots
to pooled visual effects; the simulation resolves their damage and slows.

Use `phase` to drive wave controls, card selection, victory and defeat.
`cardOffers` maps one-based completed wave numbers to three choices.
Each choice may multiply damage, fire rate or both. Custom effects such as
chain lightning need game-specific logic. Slot coordinates come from the
configuration, and upgrades add to the invested amount. Selling refunds
half the investment, rounded down.

## 3D diorama sandbox

`DioramaSandboxCoordinator` composes the exploration and tower-defense
controllers in `explore`, `defense`, or `hybrid` mode. For hybrid games,
exploration completion credits `completionGold` once and switches into
defense preparation. Call `startNextWave()` when the player is ready.
Intermediate wave completion returns to exploration, and any pending
card choice must be resolved before the next wave starts. The active wave
must finish before changing gameplay phases. Pass the player position
during defense only if the game allows the hero to keep exploring.

`DioramaCameraRig.step()` blends the game's follow and tactical poses and
accepts a callback that returns the nearest obstacle distance on the
interpolated arm. The game supplies both poses, pan and zoom bounds,
raycasts, rendering and input. The SDK can be installed offline with
`game_sdk_setup({ gameplayOnly: true })`.

## License

Apache-2.0
