/**
 * Dxcufgb's Initiative Tracker – entry point.
 *
 * A compact initiative order over the map (a ribbon or edge rail with every visible combatant's token, or a now /
 * next pill) and optional turn-order numbers on the tokens. Look and feel are client settings, so every player sets
 * it up their own way. Follows the combat the core tracker shows (game.combat).
 *
 * API: game.modules.get("dxcufgbs-initiative-tracker").api
 *   refresh()                    re-render the tracker and the token badges
 *   toggle(force?)               show/hide the tracker for this user; returns the new state (Promise<boolean>)
 *   getOrder(combat?)            [{combatantId, tokenId, sceneId, name, initiative, position, active, defeated}]
 *                                for the combatants this user can see, in initiative order (position is 1-based;
 *                                initiative is null for players). Players see allies from the start and the others
 *                                once their turn has come up in round 1; once revealed, always. Combatants hidden
 *                                in the combat tracker (eye icon) are left out; a token hidden on the map isn't.
 *   resetLook()                  put this user's look settings back to the defaults (Promise)
 *   LOOK_DEFAULTS                the default look settings (frozen object)
 *
 * Hook: Hooks.on("dxcufgbsInitiativeTrackerRender", (element, combat, context) => …) after every render of the
 * tracker on this client; `element` is the tracker's HTMLElement.
 */
import { MODULE_ID, isResponsibleGM } from "./util.js";
import { registerSettings, resetLook, LOOK_DEFAULTS } from "./settings.js";
import { refresh, refreshNow, toggle, place, markHovered, trackedCombat, visibleCombatants, forgetRevealed, trackerDebugState } from "./tracker.js";
import { refreshBadges, clearBadges, badgeCount } from "./badges.js";
import { orderNumbers } from "./order.js";
import { checkEncounter, primeEncounter, forgetEncounter, skipDeadTurn, encounterDebugState, lastMoveOf, SKIP_WAIT_MS, JUMP_OPTION } from "./encounter.js";
import { registerDebugRecorder, crumb } from "./debug-recorder.js";

function refreshAll() {
  refresh();
  refreshBadges();
}

function getOrder(combat = trackedCombat()) {
  const turns = visibleCombatants(combat);
  const numbers = orderNumbers(turns);
  const currentId = combat?.started ? combat.combatant?.id : null;
  return turns.map(c => ({
    combatantId: c.id,
    tokenId: c.tokenId,
    sceneId: c.sceneId,
    name: c.name,
    initiative: game.user.isGM ? c.initiative : null,
    position: numbers.get(c.id),
    active: c.id === currentId,
    defeated: c.isDefeated
  }));
}

Hooks.once("init", () => {
  registerSettings(refresh, refreshBadges, place);

  game.keybindings.register(MODULE_ID, "toggle", {
    name: "DXIT.Keybindings.toggle.Name",
    hint: "DXIT.Keybindings.toggle.Hint",
    editable: [],
    onDown: () => {
      toggle();
      return true;
    }
  });

  game.modules.get(MODULE_ID).api = {
    refresh: refreshAll,
    toggle,
    getOrder,
    resetLook,
    LOOK_DEFAULTS
  };

  // Optional: Dxcufgb's Debug Recorder (no dependency; does nothing without it).
  registerDebugRecorder(() => ({
    isGM: game.user.isGM,
    responsibleGM: isResponsibleGM(),
    tracker: trackerDebugState(),
    badges: badgeCount(),
    encounter: encounterDebugState()
  }));
});

Hooks.once("ready", () => {
  refreshAll();
  primeEncounter();
  window.addEventListener("resize", () => place());
  // Follow the sidebar while it opens or closes (a tracker snapped to the centre line moves with it).
  const sidebar = document.getElementById("ui-right");
  if (sidebar && "ResizeObserver" in window) new ResizeObserver(() => place()).observe(sidebar);
});

Hooks.on("canvasTearDown", clearBadges);
Hooks.on("canvasReady", refreshAll);
Hooks.on("drawToken", () => refreshBadges());
Hooks.on("hoverToken", (token, hovered) => markHovered(token.document, hovered));
Hooks.on("collapseSidebar", () => place());
Hooks.on("renderSceneNavigation", () => place());

for (const hook of [
  "createCombat", "deleteCombat", "combatStart",
  "createCombatant", "updateCombatant", "deleteCombatant"
]) Hooks.on(hook, refreshAll);

// Images, names, visibility and health of combatants.
Hooks.on("updateToken", (doc, changes) => {
  if (!trackedCombat()?.combatants.some(c => c.tokenId === doc.id)) return;
  refreshAll();
});
Hooks.on("updateActor", actor => {
  if (!trackedCombat()?.combatants.some(c => c.actorId === actor.id || c.actor === actor)) return;
  refresh();
});
// Status effects such as Invisible.
for (const hook of ["createActiveEffect", "updateActiveEffect", "deleteActiveEffect"]) {
  Hooks.on(hook, effect => {
    const actor = effect.target ?? effect.parent;
    if (trackedCombat()?.combatants.some(c => c.actor === actor || c.actorId === actor?.id)) refreshAll();
  });
}
// The last hostile falling: defeated, at 0 on its first bar, removed from the fight, or no longer hostile.
for (const hook of ["updateCombatant", "deleteCombatant", "createCombatant", "updateToken", "updateActor",
  "createActiveEffect", "deleteActiveEffect"]) Hooks.on(hook, () => checkEncounter());
Hooks.on("combatStart", combat => {
  // The number of turns includes combatants hidden from players: GM only.
  crumb("combat.start", game.user.isGM ? { turns: combat?.turns?.length ?? 0 } : {});
  primeEncounter(combat);
});
// A turn change: remember which way it went (the tracker looks ahead past the dead only when moving forward), the
// responsible GM moves on past a dead combatant (setting "skipDead"), and the tracker is drawn at once (no debounce).
Hooks.on("updateCombat", (combat, changes, options) => {
  const turnChange = "turn" in changes || "round" in changes;
  if (turnChange) {
    if (combat === trackedCombat()) {
      const direction = Number(options?.direction);
      crumb("combat.turn", { round: combat.round, turn: combat.turn, direction: Number.isFinite(direction) ? direction : 0,
        jump: !!options?.[MODULE_ID]?.[JUMP_OPTION] });
    }
    skipDeadTurn(combat, options);
    // The tracker shows the next living turn while the GM skips this dead one; if the turn hasn't moved on by
    // SKIP_WAIT_MS (the skip failed, on any client's view), draw it again so the real turn shows.
    if (lastMoveOf(combat)?.landedDead) setTimeout(() => refresh(), SKIP_WAIT_MS + 50);
  }
  if (turnChange && combat === trackedCombat()) refreshNow();
  else refresh();
  refreshBadges();
});
Hooks.on("combatStart", combat => skipDeadTurn(combat));
Hooks.on("deleteCombat", combat => {
  crumb("combat.delete");
  forgetEncounter(combat);
  forgetRevealed(combat);
});

// Player colours (ring colour "player") and who is online.
Hooks.on("updateUser", () => refresh());
