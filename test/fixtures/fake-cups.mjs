#!/usr/bin/env node
// A tiny stateful CUPS CLI stand-in used by the test suite.
// Set FAKE_CUPS_STATE to a directory. Optional: FAKE_CUPS_AUTOCOMPLETE_MS.
import fs from 'node:fs';
import path from 'node:path';

const stateDir = process.env.FAKE_CUPS_STATE;
if (!stateDir) {
  console.error('FAKE_CUPS_STATE is not set');
  process.exit(2);
}
const stateFile = path.join(stateDir, 'state.json');
const [command, ...args] = process.argv.slice(2);

function load() {
  try {
    return JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  } catch {
    return { nextJob: 1, jobs: [] };
  }
}

function save(state) {
  fs.mkdirSync(stateDir, { recursive: true });
  fs.writeFileSync(stateFile, JSON.stringify(state, null, 2));
}

function argAfter(flag) {
  const index = args.indexOf(flag);
  return index === -1 ? undefined : args[index + 1];
}

function materialize(state) {
  const delay = Number(process.env.FAKE_CUPS_AUTOCOMPLETE_MS || 250);
  for (const job of state.jobs) {
    if (job.status === 'printing' && Date.now() - job.submittedAt >= delay) {
      job.status = 'completed';
    }
  }
  return state;
}

if (command === 'lp') {
  const state = load();
  const queue = argAfter('-d') || 'fake-queue';
  const jobId = `${queue}-${state.nextJob++}`;
  state.jobs.push({
    id: jobId,
    queue,
    status: 'printing',
    submittedAt: Date.now(),
    args,
  });
  save(state);
  process.stdout.write(`request id is ${jobId} (1 file(s))\n`);
} else if (command === 'lpstat') {
  const state = materialize(load());
  save(state);
  if (args.includes('-p')) {
    const queue = args[args.length - 1];
    process.stdout.write(`printer ${queue} is idle.  enabled since Mon 01 Jan 2026 12:00:00 AM UTC\n`);
    process.exit(0);
  }
  if (args.includes('-o')) {
    const queue = args[args.length - 1];
    if (args.includes('-W') && argAfter('-W') === 'completed') {
      for (const job of state.jobs.filter((j) => j.queue === queue && j.status === 'completed')) {
        process.stdout.write(`${job.id} user 1024 Mon 01 Jan 2026 12:00:00 AM UTC\n`);
      }
      process.exit(0);
    }
    const active = state.jobs.filter((j) => j.queue === queue && j.status === 'printing');
    if (!active.length) {
      process.stderr.write('lpstat: No jobs queued.\n');
      process.exit(1);
    }
    for (const job of active) {
      process.stdout.write(`${job.id} user 1024 Mon 01 Jan 2026 12:00:00 AM UTC\n`);
      process.stdout.write('\tStatus: Printing page 1\n');
    }
    process.exit(0);
  }
} else if (command === 'cancel') {
  const state = load();
  const jobId = args[0];
  const job = state.jobs.find((j) => j.id === jobId);
  if (!job || job.status !== 'printing') {
    process.stderr.write('cancel: cancel-job failed: no such job\n');
    process.exit(1);
  }
  job.status = 'canceled';
  save(state);
} else {
  console.error(`unknown fake CUPS command: ${command}`);
  process.exit(2);
}
