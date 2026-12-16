/* Placement strategies. Each gets the holes ({start, size}, ordered by address),
 * the size needed and the Memory instance, and returns the chosen hole or null. */
const strategies = {
    // First hole (lowest address) that fits.
    firstFit(holes, needed) {
        return holes.find(h => h.size >= needed) || null;
    },

    // Smallest hole that still fits (ties: lowest address).
    bestFit(holes, needed) {
        let best = null;
        for (const h of holes) {
            if (h.size >= needed && (!best || h.size < best.size)) best = h;
        }
        return best;
    },

    // Largest hole, if it fits (ties: lowest address).
    worstFit(holes, needed) {
        let worst = null;
        for (const h of holes) {
            if (h.size >= needed && (!worst || h.size > worst.size)) worst = h;
        }
        return worst;
    },

    // Like first fit, but the search starts where the last allocation ended
    // (memory.lastEnd) and wraps around to the beginning.
    nextFit(holes, needed, memory) {
        const ordered = [
            ...holes.filter(h => h.start >= memory.lastEnd),
            ...holes.filter(h => h.start < memory.lastEnd),
        ];
        return ordered.find(h => h.size >= needed) || null;
    },
};

class Memory {
    constructor(total, { type = 'dynamic', unit = 0 } = {}) {
        this.total = total;
        this.type = type;
        this.unit = type === 'static' ? unit : 1;
        this.processes = []; // {pid, size, allocated, start}, kept sorted by start
        this.lastEnd = 0;    // used by next fit
        this.compactions = 0; // how many times compaction was needed (dynamic only)

        this.partitions = []; // static only: {start, size}
        if (type === 'static') {
            if (!(unit > 0)) throw new Error('Static allocation needs a unit (partition) size greater than 0.');
            if (total % unit !== 0) {
                throw new Error(`Available memory (${total}) must be a multiple of the unit size (${unit}).`);
            }
            for (let start = 0; start < total; start += unit) {
                this.partitions.push({ start, size: unit });
            }
        }
    }

    largestPartition() {
        return Math.max(0, ...this.partitions.map(p => p.size));
    }

    /** Free gaps (dynamic) or free partitions (static), ordered by address. */
    getHoles() {
        if (this.type === 'static') {
            return this.partitions
                .filter(part => !this.processes.some(p => p.start === part.start))
                .map(part => ({ ...part }));
        }

        const holes = [];
        let cursor = 0;
        for (const p of this.processes) {
            if (p.start > cursor) holes.push({ start: cursor, size: p.start - cursor });
            cursor = p.start + p.allocated;
        }
        if (cursor < this.total) holes.push({ start: cursor, size: this.total - cursor });
        return holes;
    }

    /**
     * Try to place a process.
     * Returns {ok: true} or {ok: false, reason}, where reason is one of:
     *   'duplicate'        - pid already in memory
     *   'full'             - not enough free memory
     *   'needs-compaction' - (dynamic) enough free memory in total, but split over several holes
     *   'too-large'        - (static) bigger than the largest partition, can never fit
     *   'no-free-partition'- (static) a big enough partition exists but is occupied
     */
    allocate(pid, size, strategy = 'firstFit') {
        if (this.processes.some(p => p.pid === pid)) return { ok: false, reason: 'duplicate' };

        const needed = size;
        const holes = this.getHoles();
        const hole = strategies[strategy](holes, needed, this);

        if (!hole) {
            if (this.type === 'static') {
                return { ok: false, reason: needed > this.largestPartition() ? 'too-large' : 'no-free-partition' };
            }
            // Enough free memory in total, but split across several holes?
            return { ok: false, reason: this.freeMemory() >= needed ? 'needs-compaction' : 'full' };
        }

        // Static: the process takes the WHOLE partition. Dynamic: just what it needs.
        const allocated = this.type === 'static' ? hole.size : needed;
        this.processes.push({ pid, size, allocated, start: hole.start });
        this.processes.sort((a, b) => a.start - b.start);
        this.lastEnd = hole.start + allocated;
        return { ok: true, hole: { ...hole } }; // the hole that was chosen (before placing)
    }

    release(pid) {
        const before = this.processes.length;
        this.processes = this.processes.filter(p => p.pid !== pid);
        return this.processes.length < before;
    }

    /**
     * Dynamic only (static partitions are fixed, so there is nothing to compact).
     * Slides every process to the start of memory, keeping their order, so all
     * free space becomes ONE hole at the end.
     */
    compact() {
        if (this.type === 'static') throw new Error('Static allocation cannot be compacted.');
        let cursor = 0;
        for (const p of this.processes) {
            p.start = cursor;
            cursor += p.allocated;
        }
        this.lastEnd = cursor; // next fit continues from the single remaining hole
    }

    /**
     * allocate(), but when the only problem is that the free memory is split
     * over several holes, compact first and try again.
     * Returns {ok: true, compacted: boolean} or the failure from allocate().
     */
    allocateOrCompact(pid, size, strategy) {
        const first = this.allocate(pid, size, strategy);
        if (first.reason !== 'needs-compaction') return { ...first, compacted: false };

        this.compact();
        this.compactions++;
        const second = this.allocate(pid, size, strategy);
        return { ...second, compacted: second.ok };
    }

    /* ---------- Statistics (used by the report) ---------- */
    usedMemory() { return this.processes.reduce((sum, p) => sum + p.allocated, 0); }
    freeMemory() { return this.total - this.usedMemory(); }
    largestHole() { return Math.max(0, ...this.getHoles().map(h => h.size)); }

    /** Bytes reserved but not requested (e.g. a 90-byte process in a 128-byte fixed partition wastes 38). */
    internalFragmentation() {
        return this.processes.reduce((sum, p) => sum + (p.allocated - p.size), 0);
    }

    /** Free memory that cannot be used for a request as big as all the free memory. */
    externalFragmentation() {
        return this.freeMemory() - this.largestHole();
    }
}

if (typeof module !== 'undefined') module.exports = { Memory, strategies };
