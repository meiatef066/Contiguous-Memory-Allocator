// One Memory per placement strategy. Every process is offered to all four, so
// the strategies can be compared on exactly the same input.
const STRATEGIES = [
    { key: 'firstFit', label: 'First Fit', short: 'FF',
      desc: 'Scans memory from address 0 and takes the FIRST hole that is big enough. Fast, but small holes pile up at the start.',
      why: 'it was the first hole, scanning from address 0, that was big enough' },
    { key: 'bestFit',  label: 'Best Fit',  short: 'BF',
      desc: 'Checks ALL holes and takes the SMALLEST one that is big enough. Leaves the smallest leftover, but often creates tiny useless holes.',
      why: 'it was the smallest hole that was big enough' },
    { key: 'worstFit', label: 'Worst Fit', short: 'WF',
      desc: 'Checks ALL holes and takes the LARGEST one. The leftover stays big enough to be reused, but big holes get used up quickly.',
      why: 'it was the largest hole' },
    { key: 'nextFit',  label: 'Next Fit',  short: 'NF',
      desc: 'Like First Fit, but keeps going from where the LAST allocation ended and wraps around at the end of memory.',
      why: 'it was the first big-enough hole after the previous allocation (wrapping around to the start if needed)' },
];
let lastEvents = {};   // per strategy: what happened on the latest action (shown on its card)
let lastPlacedPid = null; // newest placed process, highlighted in the bars
let memories = null; // {firstFit: Memory, bestFit: Memory, ...} once memory is set
const MAX_LOGS = 50; // oldest log entries are dropped beyond this
let nextPid = 1;     // auto-incrementing process id

const $ = id => document.getElementById(id);
const COLORS = ['#4e79a7', '#f28e2b', '#59a14f', '#b07aa1', '#76b7b2', '#edc948', '#ff9da7', '#9c755f'];

function allocType() {
    const checked = document.querySelector('input[name="allocType"]:checked');
    return checked ? checked.value : null;
}

function warnSetup(text, field = null) {
    $('setupMessage').textContent = text;
    clearInvalid();
    if (field) field.classList.add('invalid');
    return false;
}

function clearInvalid() {
    document.querySelectorAll('.invalid').forEach(el => el.classList.remove('invalid'));
}

function clearSetupWarning() {
    $('setupMessage').textContent = '';
    clearInvalid();
}

function say(text, isError = false) {
    const el = $('message');
    el.textContent = text;
    el.className = isError ? 'error' : 'ok';

    if (memories) {
        const li = document.createElement('li');
        li.textContent = text;
        $('logList').prepend(li);
        // Keep only the newest MAX_LOGS entries.
        while ($('logList').children.length > MAX_LOGS) $('logList').lastElementChild.remove();
    }
}

/* ---------- Step 1: set memory ---------- */

// The unit size is only asked for in static (fixed) allocation.
document.querySelectorAll('input[name="allocType"]').forEach(radio =>
    radio.addEventListener('change', () => {
        $('staticOptions').hidden = allocType() !== 'static';
    })
);

// Clear the warning as soon as the user fixes something.
['totalMemory', 'unitSize'].forEach(id => $(id).addEventListener('input', clearSetupWarning));
document.querySelectorAll('input[name="allocType"]').forEach(r => r.addEventListener('change', clearSetupWarning));

$('setMemory').addEventListener('click', () => {
    const total = parseInt($('totalMemory').value, 10);
    const type = allocType();

    // 1. Available memory
    if (!(total > 0)) {
        return warnSetup('Please enter the available memory size (a number greater than 0).', $('totalMemory'));
    }

    // 2. Allocation type
    if (!type) {
        return warnSetup('Please select an allocation type: Dynamic or Static.', $('allocTypeGroup'));
    }

    // 3. Unit size (static only)
    let options = { type };
    if (type === 'static') {
        const unit = parseInt($('unitSize').value, 10);
        if (!(unit > 0)) {
            return warnSetup('Static allocation needs a unit size (the size of each fixed partition).', $('unitSize'));
        }
        options.unit = unit;
    }

    try {
        memories = {};
        for (const st of STRATEGIES) memories[st.key] = new Memory(total, options);
    } catch (err) {
        // e.g. memory is not a multiple of the unit size
        memories = null;
        return warnSetup(err.message, $('unitSize'));
    }

    clearSetupWarning();

    nextPid = 1;
    lastPlacedPid = null;
    lastEvents = {};
    $('logList').innerHTML = '';
    $('controls').hidden = false;
    $('state').hidden = false;
    $('logs').hidden = false;
    $('report').hidden = false;

    say(type === 'static'
        ? `Memory set: ${total} bytes, static allocation, ${memories.firstFit.partitions.length} partitions of ${options.unit} bytes.`
        : `Memory set: ${total} bytes, dynamic allocation.`);
    render();
});

/* ---------- Step 2: add / release ---------- */

function reasonText(reason) {
    switch (reason) {
        case 'needs-compaction': return 'needs compaction';
        case 'too-large':        return `larger than a partition (${memories.firstFit.unit} bytes), so it can never fit`;
        case 'no-free-partition': return 'every partition big enough is already taken';
        default:                 return 'not enough free memory';
    }
}

/** Offer one process to all four strategies and explain what each one did. */
function addProcess(size) {
    const pid = nextPid;
    const placed = [], failed = [];
    for (const st of STRATEGIES) {
        // Compacts automatically when there is enough free memory but no single hole fits.
        const result = memories[st.key].allocateOrCompact(pid, size, st.key);
        (result.ok ? placed : failed).push({ st, result });

        if (result.ok) {
            const hole = result.hole;
            const p = memories[st.key].processes.find(x => x.pid === pid);
            const isStatic = memories[st.key].type === 'static';
            const left = hole.size - p.allocated;
            lastEvents[st.key] = {
                kind: 'ok',
                text: (result.compacted ? 'Memory was compacted first (no single hole was big enough). ' : '') +
                      `P${pid} (${size} bytes) went into the hole at address ${hole.start} (size ${hole.size}): ` +
                      `${st.why}. ` +
                      (isStatic
                          ? (p.allocated > size ? `${p.allocated - size} bytes are wasted inside the partition (internal fragmentation).` : 'Perfect fit.')
                          : (left > 0 ? `${left} bytes stay free as a smaller hole.` : 'Perfect fit, the hole is used up.')),
            };
        } else {
            lastEvents[st.key] = { kind: 'fail', text: `P${pid} (${size} bytes) could not be placed: ${reasonText(result.reason)}.` };
        }
    }
    const compacted = placed.filter(x => x.result.compacted).map(x => x.st.label);

    if (placed.length) {
        nextPid++;
        lastPlacedPid = pid;
        const compactNote = compacted.length ? `Memory compacted (${compacted.join(', ')}) and ` : '';
        say(failed.length
            ? `${compactNote}P${pid} (${size} bytes) placed in ${placed.map(x => x.st.label).join(', ')}; ` +
              `could not be placed in ${failed.map(x => `${x.st.label} (${reasonText(x.result.reason)})`).join(', ')}.`
            : `${compactNote}P${pid} (${size} bytes) added successfully${compacted.length ? '' : ' in all strategies'}.`);
    } else {
        const reasons = new Set(failed.map(x => x.result.reason));
        if (reasons.size === 1 && reasons.has('full')) say('Memory is full. Cannot add more processes.', true);
        else say(`P${pid} (${size} bytes) could not be placed: ` +
                 failed.map(x => `${x.st.label} (${reasonText(x.result.reason)})`).join(', ') + '.', true);
    }
    render();
}

function releaseEverywhere(pid) {
    let released = false;
    for (const st of STRATEGIES) {
        const was = memories[st.key].release(pid);
        released = was || released;
        lastEvents[st.key] = {
            kind: 'info',
            text: was
                ? `P${pid} released. Its space is free again` +
                  (memories[st.key].type === 'static' ? ' (the partition becomes a free hole).' : ' (neighbouring holes merge into one bigger hole).')
                : `P${pid} was never placed in this strategy, nothing to release.`,
        };
    }
    lastPlacedPid = null;
    if (released) say(`P${pid} released.`);
    render();
}

// Form submit, so pressing Enter in the size box also adds the process.
$('addForm').addEventListener('submit', event => {
    event.preventDefault();
    if (!memories) return warnSetup('Set the memory first (step 1).', $('totalMemory'));

    const size = parseInt($('processSize').value, 10);
    if (!(size > 0)) {
        say('Enter a process size greater than 0.', true);
        return $('processSize').classList.add('invalid');
    }
    addProcess(size);
    $('processSize').value = '';
    $('processSize').focus();
});

$('processSize').addEventListener('input', () => $('processSize').classList.remove('invalid'));

// One listener for every Release button in the table (rows are re-created on each render).
$('processRows').addEventListener('click', event => {
    const button = event.target.closest('button[data-pid]');
    if (!button) return;
    if (!memories) return warnSetup('Set the memory first (step 1).', $('totalMemory'));
    releaseEverywhere(parseInt(button.dataset.pid, 10));
});

/* ---------- Learning helpers ---------- */

// Loads a ready-made situation where the four strategies make DIFFERENT choices.
$('loadExample').addEventListener('click', () => {
    $('totalMemory').value = 1700;
    document.querySelector('input[name="allocType"][value="dynamic"]').checked = true;
    $('staticOptions').hidden = true;
    $('setMemory').click();

    [100, 500, 200, 300, 600].forEach(addProcess); // P1..P5
    releaseEverywhere(2);                           // hole of 500 at address 100
    releaseEverywhere(4);                           // hole of 300 at address 800
    say('Example loaded: two holes (500 and 300 bytes). Now add a 212-byte process, then a 100-byte process, and compare where each strategy puts them.');
    $('processSize').value = 212;
    $('processSize').focus();
});

function currentTip() {
    const procs = Math.max(...STRATEGIES.map(st => memories[st.key].processes.length));
    const maxHoles = Math.max(...STRATEGIES.map(st => memories[st.key].getHoles().length));
    const isStatic = memories.firstFit.type === 'static';

    if (!procs) return 'Add a few processes first. At this point all four strategies look the same, because there is only one choice of hole.';
    if (maxHoles < 2) {
        return isStatic
            ? 'Release a process, then add a smaller one: it still takes the WHOLE partition, and the unused part is wasted (internal fragmentation).'
            : 'Release a process from the middle to create a hole, then add a smaller process. With two or more holes the strategies start choosing differently.';
    }
    return isStatic
        ? 'Several partitions are free. Add a process and see which free partition each strategy picks, and how much of it is wasted.'
        : 'Try a process that fits in more than one hole and compare the bars. Then try one bigger than every hole but smaller than the total free memory: that forces a compaction.';
}

/* ---------- Rendering (called after EVERY change) ---------- */
function render() {
    renderStrategyViews();
    renderProcessTable();
    renderReport();
    $('tip').textContent = currentTip();
    $('nextPid').textContent = `P${nextPid}`;
}

function colorOf(pid) {
    return COLORS[(pid - 1) % COLORS.length];
}

/** One address-ordered bar: processes, wasted space inside partitions, and holes. */
function buildBar(mem) {
    const segments = [];
    for (const p of mem.processes) {
        segments.push({ start: p.start, size: p.size, label: `P${p.pid}`, kind: 'process', pid: p.pid });
        if (p.allocated > p.size) {
            segments.push({ start: p.start + p.size, size: p.allocated - p.size, label: 'wasted', kind: 'waste' });
        }
    }
    for (const h of mem.getHoles()) {
        segments.push({ start: h.start, size: h.size, label: 'free', kind: 'hole' });
    }
    segments.sort((a, b) => a.start - b.start);

    const bar = document.createElement('div');
    bar.className = 'memory-bar';
    for (const s of segments) {
        const div = document.createElement('div');
        div.className = `segment ${s.kind === 'process' ? '' : s.kind}`;
        div.style.flexGrow = s.size;
        if (s.kind === 'process') div.style.background = colorOf(s.pid);
        if (s.kind === 'process' && s.pid === lastPlacedPid) div.classList.add('just-placed');
        div.title = `${s.label}: ${s.start}–${s.start + s.size - 1} (${s.size} bytes)`;
        div.textContent = `${s.label} (${s.size})`;
        bar.appendChild(div);
    }
    return bar;
}

/** Address ruler: 0 ... total, so you can read real addresses off the bar. */
function buildRuler(mem) {
    const ruler = document.createElement('div');
    ruler.className = 'ruler';
    for (const frac of [0, 0.25, 0.5, 0.75, 1]) {
        const tick = document.createElement('span');
        tick.style.left = `${frac * 100}%`;
        tick.textContent = frac === 1 ? mem.total : Math.round(mem.total * frac);
        ruler.appendChild(tick);
    }
    return ruler;
}

function renderStrategyViews() {
    const container = $('strategyViews');
    container.innerHTML = '';

    for (const st of STRATEGIES) {
        const mem = memories[st.key];
        const holes = mem.getHoles();

        const card = document.createElement('div');
        card.className = 'strategy-card';

        const title = document.createElement('h3');
        title.textContent = st.label;

        const isStatic = mem.type === 'static';
        const tiles = [
            ['Available', mem.freeMemory(), 'Total free bytes'],
            ['Occupied', mem.usedMemory(), 'Bytes used by processes'],
            ['Holes', holes.length, 'Number of separate free blocks'],
            ['Largest hole', mem.largestHole(), 'The biggest single block a new process could use'],
            isStatic
                ? ['Internal frag.', mem.internalFragmentation(), 'Bytes wasted inside partitions']
                : ['External frag.', mem.externalFragmentation(), 'Free bytes outside the largest hole'],
        ];
        const stats = document.createElement('div');
        stats.className = 'stat-tiles';
        stats.innerHTML = tiles.map(([label, value, hint]) =>
            `<div class="stat" title="${hint}"><span class="stat-value">${value}</span><span class="stat-label">${label}</span></div>`
        ).join('');

        // Usage meter: how full this memory is
        const pct = Math.round((mem.usedMemory() / mem.total) * 100);
        const meter = document.createElement('div');
        meter.className = 'meter';
        meter.title = `${pct}% occupied`;
        meter.innerHTML = `<div class="meter-fill" style="width:${pct}%"></div><span>${pct}% occupied</span>`;

        const holeList = document.createElement('div');
        holeList.className = 'hole-list';
        holeList.innerHTML = '<span class="hole-list-title">Hole list</span>' + (holes.length
            ? holes.map(h => `<span class="hole-chip" title="${h.size} free bytes">${h.start}–${h.start + h.size - 1} <b>${h.size}</b></span>`).join('')
            : '<span class="hole-chip none">no holes</span>');

        const desc = document.createElement('p');
        desc.className = 'strategy-desc';
        desc.textContent = st.desc;

        const event = lastEvents[st.key];
        const what = document.createElement('p');
        what.className = `strategy-event ${event ? event.kind : ''}`;
        what.textContent = event ? event.text : 'Nothing has happened yet.';

        card.append(title, desc, buildBar(mem), buildRuler(mem), what, meter, stats, holeList);
        container.appendChild(card);
    }
}

function renderProcessTable() {
    // Union of the processes in every strategy (one may place a process another cannot).
    const byPid = new Map();
    for (const st of STRATEGIES) {
        for (const p of memories[st.key].processes) byPid.set(p.pid, p.size);
    }
    const pids = [...byPid.keys()].sort((a, b) => a - b);

    if (!pids.length) {
        $('processRows').innerHTML = '<tr><td colspan="4" class="empty">No processes in memory.</td></tr>';
        return;
    }
    $('processRows').innerHTML = pids.map(pid => {
        const chips = STRATEGIES.map(st => {
            const inside = memories[st.key].processes.some(p => p.pid === pid);
            return `<span class="chip ${inside ? '' : 'no'}" title="${st.label}: ${inside ? 'placed' : 'not placed'}">${st.short}</span>`;
        }).join('');
        return `
        <tr>
            <td><span class="swatch" style="background:${colorOf(pid)}"></span>P${pid}</td>
            <td>${byPid.get(pid)}</td>
            <td>${chips}</td>
            <td><button type="button" data-pid="${pid}">Release</button></td>
        </tr>`;
    }).join('');
}

/**
 * Result comparison of the four strategies.
 * Dynamic allocation -> external fragmentation (internal is always 0).
 * Static allocation  -> internal fragmentation (partitions are fixed).
 */
function renderReport() {
    const isStatic = memories.firstFit.type === 'static';
    const fragOf = mem => isStatic ? mem.internalFragmentation() : mem.externalFragmentation();

    $('compactHeader').hidden = isStatic; // partitions are fixed: nothing to compact
    $('fragHeader').textContent = isStatic ? 'Internal fragmentation' : 'External fragmentation';
    $('reportNote').textContent = isStatic
        ? 'Internal fragmentation = bytes reserved inside a partition but not used by its process. Lowest is best.'
        : 'External fragmentation = free memory minus the largest hole (free bytes that cannot serve one big request). ' +
          'Compactions needed = times a process fit in the total free memory but not in any single hole, so memory was compacted. Lowest is best.';

    const values = STRATEGIES.map(st => fragOf(memories[st.key]));
    const best = Math.min(...values);
    const distinct = new Set(values).size > 1; // only highlight when strategies actually differ

    $('reportRows').innerHTML = STRATEGIES.map((st, i) => {
        const mem = memories[st.key];
        const holes = mem.getHoles();
        const holeText = holes.length
            ? `${holes.length} (${holes.map(h => h.size).join(', ')})`
            : '0';
        const isBest = distinct && values[i] === best;
        return `
        <tr>
            <td>${st.label}</td>
            <td>${mem.processes.length}</td>
            <td>${mem.freeMemory()}</td>
            <td>${mem.usedMemory()}</td>
            <td>${holeText}</td>
            ${isStatic ? '' : `<td>${mem.compactions}</td>`}
            <td class="${isBest ? 'best' : ''}">${values[i]}${isBest ? ' ✔ lowest' : ''}</td>
        </tr>`;
    }).join('');
}
