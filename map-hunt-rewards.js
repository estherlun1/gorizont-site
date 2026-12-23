// Map Hunt rewards are handled centrally by game-rewards-yandex.js.
// This compatibility module intentionally does not register a second event
// listener: loading two handlers could submit the same completion twice.
// Keep this file as a documented legacy import target for older page bundles.
export {};
