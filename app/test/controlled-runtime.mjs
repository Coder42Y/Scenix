// Loaded by unpackaged, opted-in fixture runs only. No network, subprocess,
// filesystem, or renderer control surface belongs to this adapter.
import assert from 'node:assert/strict';
import { canvasClarification } from '../src/handoff.mjs';

export function createControlledRuntime() {
  let available = true;
  let received = 0;
  const notifications = new Map();
  const cli = {
    id: 'fixture-cli', label: 'Fixture CLI',
    available: () => available,
    open({ current, handoff, acceptSummary, dashboard, onCliInput, onText, canvasUnavailable }) {
      return {
        async prompt(text) {
          if (!current()) throw new Error('Fixture turn already settled.');
          received++;
          onCliInput({ text, handoff });
          if (handoff) {
            acceptSummary({ goal: 'continue-analysis', completed: handoff.canvas ? 'updated-canvas' : 'no-verified-result',
              todo: canvasUnavailable ? 'clarify-request' : 'answer-request' });
            if (handoff.canvas) await dashboard({ ...handoff.canvas, title: 'Fixture CLI Canvas' });
            if (canvasUnavailable) {
              // Regression probe: even an adapter that guesses COUNT may not overwrite the chart.
              await assert.rejects(async () => dashboard({ dimension: 'month', title: 'Unexpected COUNT' }),
                { message: canvasClarification });
              onText(canvasClarification);
              return;
            }
          }
          onText('Fixture CLI 已处理。');
        },
        dispose() {},
      };
    },
  };
  return {
    cli,
    notify(projectLabel, phase, onClick) { notifications.set(`${projectLabel}:${phase}`, onClick); },
    controls: Object.freeze({
      setAvailable(value) { available = value === true; },
      count() { return received; },
      clickNotification(projectLabel, phase) {
        const onClick = notifications.get(`${projectLabel}:${phase}`);
        if (!onClick) return false;
        onClick();
        return true;
      },
    }),
  };
}
