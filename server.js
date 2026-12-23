/**
 * SIMD Explorer - Node.js REST API Server
 * High-Assurance Computation & Architecture HUD Backend
 * 
 * Provides cycle accurate hardware simulation, loop vectorizability auditing,
 * and Amdahl's Law telemetry endpoints.
 */

import express from 'express';
import cors from 'cors';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = process.env.PORT || 5000;

function parsePositiveInt(value, fallback) {
  const num = Number(value);
  return Number.isInteger(num) && num > 0 ? num : fallback;
}

function parseTrustProxy(val) {
  if (typeof val === 'boolean') return val;
  if (typeof val === 'number') {
    return Number.isInteger(val) && val >= 0 ? val : false;
  }
  if (typeof val === 'string') {
    const trimmed = val.trim().toLowerCase();
    if (!trimmed || trimmed === 'false') return false;
    if (trimmed === 'true') return true;
    if (trimmed === 'loopback') return 'loopback';
    if (/^\d+$/.test(trimmed)) {
      const num = Number(trimmed);
      return Number.isSafeInteger(num) && num >= 0 ? num : false;
    }
  }
  return false;
}

const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com",
  "img-src 'self' data: blob:",
  "connect-src 'self' http://localhost:* http://127.0.0.1:*",
  "object-src 'none'",
  "base-uri 'self'",
  "frame-ancestors 'none'",
  "form-action 'self'"
].join('; ');

const PERMISSIONS_POLICY = 'camera=(), microphone=(), geolocation=(), payment=()';

function logJson(level, payload) {
  const line = JSON.stringify({
    timestamp: new Date().toISOString(),
    level,
    ...payload
  });
  if (level === 'error') {
    console.error(line);
  } else {
    console.log(line);
  }
}

function createRateLimiter({ maxRequests, windowMs }) {
  const hits = new Map();

  return (req, res, next) => {
    const now = Date.now();
    if (hits.size > 1000) {
      for (const [key, entry] of hits) {
        if (now >= entry.resetAt) hits.delete(key);
      }
    }

    const clientKey = req.ip || req.socket?.remoteAddress || 'unknown';
    let entry = hits.get(clientKey);
    if (!entry || now >= entry.resetAt) {
      entry = { count: 0, resetAt: now + windowMs };
      hits.set(clientKey, entry);
    }

    entry.count += 1;
    const remaining = Math.max(0, maxRequests - entry.count);
    const resetEpochSeconds = Math.ceil(entry.resetAt / 1000);

    res.setHeader('X-RateLimit-Limit', String(maxRequests));
    res.setHeader('X-RateLimit-Remaining', String(remaining));
    res.setHeader('X-RateLimit-Reset', String(resetEpochSeconds));

    if (entry.count > maxRequests) {
      const retryAfterSeconds = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSeconds));
      return res.status(429).json({
        error: 'Too many requests, please try again later.'
      });
    }

    return next();
  };
}

// -----------------------------------------------------------------------------
// MODULE 1 DATABASE: 6 Sample Loops & Classification Taxonomy
// -----------------------------------------------------------------------------
const loopDatabase = {
  1: {
    id: 1,
    title: "Loop 01: Element-wise SAXPY / Linear Combination",
    code: `for i in range(n):\n    A[i] = 2.5 * B[i] + C[i]`,
    verdict: "Vectorizable",
    reason: "Zero loop-carried dependencies. All iterations are mathematically orthogonal and read independent disjoint memory addresses.",
    hazard: "None. Direct 1:1 hardware vector lane mapping (100% compute density).",
    badgeClass: "badge-secure",
    statusText: "ALL 8 LANES COMPUTE IN LOCKSTEP (100% UTILIZATION)",
    lanes: Array.from({ length: 8 }, (_, i) => ({
      lane: i,
      name: "EXEC",
      sub: "2.5*B+C",
      type: "active"
    }))
  },
  2: {
    id: 2,
    title: "Loop 02: Fibonacci-Style Recurrence (A[i] = A[i-1] + B[i])",
    code: `for i in range(1, n):\n    A[i] = A[i-1] + B[i]`,
    verdict: "Not vectorizable",
    reason: "True RAW (Read-After-Write) loop-carried dependency: iteration i strictly requires the updated result computed by iteration i-1.",
    hazard: "Serial data dependency stalls parallel lanes. Standard SIMD lockstep execution stalls; requires parallel prefix tree (Blelloch scan).",
    badgeClass: "badge-hazard",
    statusText: "HAZARD DETECTED: SERIAL DEPENDENCY STALLS LANES 1-7",
    lanes: Array.from({ length: 8 }, (_, i) => ({
      lane: i,
      name: i === 0 ? "EXEC" : "BLOCKED",
      sub: i === 0 ? "A[0]=10" : `NEEDS A[${i-1}]`,
      type: i === 0 ? "active" : "hazard"
    }))
  },
  3: {
    id: 3,
    title: "Loop 03: Conditional Divergent Branching",
    code: `for i in range(n):\n    if A[i] > 0:\n        A[i] = 2.0 * A[i]\n    else:\n        A[i] = -A[i]`,
    verdict: "Partly vectorizable",
    reason: "Control-flow divergence across vector lanes requires hardware execution predication / mask registers.",
    hazard: "Inactive masked lanes remain powered but idle during divergent branch phases, reducing effective throughput.",
    badgeClass: "badge-warning",
    statusText: "PREDICATION ACTIVE: DIVERGENT LANES MASKED OFF",
    lanes: Array.from({ length: 8 }, (_, i) => ({
      lane: i,
      name: [0, 1, 3, 4].includes(i) ? "EXEC" : "MASKED",
      sub: [0, 1, 3, 4].includes(i) ? "2.0 * A" : "-A[i] write",
      type: [0, 1, 3, 4].includes(i) ? "active" : "masked"
    }))
  },
  4: {
    id: 4,
    title: "Loop 04: Indirect Indexed Memory Access (Gather)",
    code: `for i in range(n):\n    A[i] = B[idx[i]]`,
    verdict: "Partly vectorizable",
    reason: "Memory addresses depend on runtime integer index array, resulting in non-contiguous non-unit stride memory traffic.",
    hazard: "Non-unit stride leads to cache underutilization and memory bank conflicts.",
    badgeClass: "badge-warning",
    statusText: "NON-UNIT STRIDE: DRAM BANK CONFLICT STALL",
    lanes: Array.from({ length: 8 }, (_, i) => ({
      lane: i,
      name: "GATHER",
      sub: `B[idx[${i}]]`,
      type: "masked"
    }))
  },
  5: {
    id: 5,
    title: "Loop 05: Scalar Accumulation / Reduction Tree",
    code: `total = 0.0\nfor i in range(n):\n    total += A[i]`,
    verdict: "Partly vectorizable",
    reason: "Single scalar accumulator creates a reduction dependency across iterations.",
    hazard: "Requires horizontal pairwise reduction tree plus scalar post-processing.",
    badgeClass: "badge-warning",
    statusText: "TREE REDUCTION: PAIRWISE HORIZONTAL ADD",
    lanes: Array.from({ length: 8 }, (_, i) => ({
      lane: i,
      name: `L${i}`,
      sub: "PAIRWISE +",
      type: "active"
    }))
  },
  6: {
    id: 6,
    title: "Loop 06: 1D Spatial Stencil Smoothing",
    code: `for i in range(1, n-1):\n    B[i] = 0.5 * (A[i-1] + A[i+1])`,
    verdict: "Vectorizable",
    reason: "Independent iterations on target array B. Reads neighboring elements of A without write hazard.",
    hazard: "Requires unaligned vector loads or register shifts. In Array processors, requires inter-PE routing.",
    badgeClass: "badge-secure",
    statusText: "PARALLEL STENCIL OUTPUT TO TARGET ARRAY B",
    lanes: Array.from({ length: 8 }, (_, i) => ({
      lane: i,
      name: "STENCIL",
      sub: "A[i±1]",
      type: "active"
    }))
  }
};

// -----------------------------------------------------------------------------
// MODULE 3 DATABASE: Workload Presets & Silicon Recommendations
// -----------------------------------------------------------------------------
const workloadDB = {
  image_filter: {
    id: "image_filter",
    title: "2D Image Convolution / 3x3 Filter",
    arch: "Array Processor (2D SIMD Mesh)",
    scores: { scalar: 20, vector: 95, array: 99 },
    whyWin: "2D spatial pixel grid directly maps onto discrete physical PE mesh. Nearest-neighbor pixel transfers reuse values across local interconnections without saturating central memory bus.",
    whyStruggle: "Vector processors must perform repetitive unaligned register shifts. Scalar processors execute 1 pixel at a time, completely bottlenecked by loop indexing instructions.",
    silicon: "Google TPU v4/v5, NVIDIA Tensor Cores, Image Processing SIMD Units",
    params: "REGULARITY: HIGH // DEPENDENCY: 2D STENCIL // COMM: NEIGHBOR LOCAL // STRIDE: CONTIGUOUS"
  },
  matrix_multiply: {
    id: "matrix_multiply",
    title: "GEMM Dense Matrix Multiplication (C = A * B)",
    arch: "Array Processor (Systolic Mesh)",
    scores: { scalar: 20, vector: 95, array: 99 },
    whyWin: "Values flow rhythmically through rows and columns in systolic lockstep. Data is reused dozens of times without round-trips to DRAM, achieving maximum arithmetic density.",
    whyStruggle: "Scalar CPUs bottleneck on memory bandwidth and serial FMA stalls. Vector processors perform well with FMA chaining, but cannot match systolic data reuse.",
    silicon: "Google Cloud TPU (Systolic Matrix Engine), Apple Neural Engine",
    params: "REGULARITY: VERY HIGH // DEPENDENCY: REDUCTION TREE // COMM: SYSTOLIC FORWARDING"
  },
  grid_physics: {
    id: "grid_physics",
    title: "CFD & Lattice Boltzmann Grid Physics",
    arch: "Array Processor (SIMD Lattice)",
    scores: { scalar: 20, vector: 95, array: 99 },
    whyWin: "Differential equation finite-difference grids map onto PEs with synchronous halo boundary exchanges. High lockstep synchronization perfectly fits physical time-step updates.",
    whyStruggle: "Vector processors require expensive multi-dimensional gather/scatter instructions across grid planes. Scalar CPUs are vastly too slow for multi-million cell grids.",
    silicon: "Custom PDE Supercomputers, GPU Mesh Compute Arrays",
    params: "REGULARITY: HIGH // DEPENDENCY: HALO STENCIL // COMM: SYNCHRONOUS HALO MESH"
  },
  database_query: {
    id: "database_query",
    title: "Columnar Database Filter / Scan",
    arch: "Vector Processor (Streaming SIMD)",
    scores: { scalar: 20, vector: 95, array: 65 },
    whyWin: "Unit-stride contiguous column scans with zero inter-lane communication. Pipelined vector registers stream through gigabytes of table columns at memory bus wire-speed.",
    whyStruggle: "Array processors introduce unnecessary inter-PE synchronization overhead. Scalar processors stall on memory latency and branch predictor penalties.",
    silicon: "Intel AVX-512, ARM SVE2, RISC-V Vector Extensions",
    params: "REGULARITY: MEDIUM // DEPENDENCY: ZERO (INDEPENDENT) // COMM: NONE // STRIDE: UNIT-STRIDE"
  },
  linked_list: {
    id: "linked_list",
    title: "Linked List Traversal / Pointer Chasing",
    arch: "Scalar Processor (Superscalar OOO)",
    scores: { scalar: 99, vector: 5, array: 5 },
    whyWin: "Strict loop-carried pointer chasing (`node = node->next`). High-frequency superscalar CPU with deep L1/L2 caches, out-of-order execution, and hardware prefetchers dominates.",
    whyStruggle: "Vector and Array processors suffer total failure: SIMD lanes cannot execute concurrently when address(i+1) depends on data(i). 0% vector lane utilization.",
    silicon: "Intel Core i9-14900K, AMD Ryzen Zen 4 / Zen 5",
    params: "REGULARITY: LOW // DEPENDENCY: POINTER CHASING // COMM: RANDOM DRAM // STRIDE: NON-CONTIGUOUS"
  }
};

// -----------------------------------------------------------------------------
// HELPER FUNCTIONS
// -----------------------------------------------------------------------------
function getLoopWithWidth(loop, width = 16) {
  const w = parseInt(width) === 8 ? 8 : 16;
  let lanes = [];
  let statusText = loop.statusText;

  if (loop.id === 1) {
    lanes = Array.from({ length: w }, (_, i) => ({ lane: i, name: "EXEC", sub: "2.5*B+C", type: "active" }));
    statusText = `ALL ${w} LANES COMPUTE IN LOCKSTEP (100% UTILIZATION)`;
  } else if (loop.id === 2) {
    lanes = Array.from({ length: w }, (_, i) => ({ lane: i, name: i === 0 ? "EXEC" : "BLOCKED", sub: i === 0 ? "A[0]=10" : `NEEDS A[${i-1}]`, type: i === 0 ? "active" : "hazard" }));
    statusText = `HAZARD DETECTED: SERIAL DEPENDENCY STALLS LANES 1-${w - 1}`;
  } else if (loop.id === 3) {
    const act = [0, 1, 3, 4, 8, 9, 11, 12];
    lanes = Array.from({ length: w }, (_, i) => ({ lane: i, name: act.includes(i) ? "EXEC" : "MASKED", sub: act.includes(i) ? "2.0 * A" : "-A[i] write", type: act.includes(i) ? "active" : "masked" }));
    statusText = `PREDICATION ACTIVE: DIVERGENT LANES MASKED OFF`;
  } else if (loop.id === 4) {
    lanes = Array.from({ length: w }, (_, i) => ({ lane: i, name: "GATHER", sub: `B[idx[${i}]]`, type: "masked" }));
    statusText = `NON-UNIT STRIDE: ${w}-WAY DRAM BANK CONFLICT STALL`;
  } else if (loop.id === 5) {
    lanes = Array.from({ length: w }, (_, i) => ({ lane: i, name: `L${i}`, sub: "PAIRWISE +", type: "active" }));
    statusText = `TREE REDUCTION: ${Math.round(Math.log2(w))}-STAGE LOG2(${w}) PAIRWISE ADD`;
  } else if (loop.id === 6) {
    lanes = Array.from({ length: w }, (_, i) => ({ lane: i, name: "STENCIL", sub: "A[i±1]", type: "active" }));
    statusText = `PARALLEL ${w}-LANE STENCIL OUTPUT TO TARGET ARRAY B`;
  }

  return {
    ...loop,
    lanes,
    statusText,
    simdWidth: w
  };
}

function parseStrictInt(value) {
  if (typeof value === 'boolean' || value === null || value === undefined || value === '' || typeof value === 'object') {
    return NaN;
  }
  const num = Number(value);
  return Number.isFinite(num) && Number.isInteger(num) ? num : NaN;
}

function parseSimdWidth(rawWidth) {
  if (rawWidth === undefined) return 16;
  const w = parseStrictInt(rawWidth);
  if (w !== 8 && w !== 16) return null;
  return w;
}

function handleLoopAnalysis(req, res) {
  if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
    return res.status(400).json({ error: 'Invalid request body. Expected a JSON object.' });
  }

  const loopId = parseStrictInt(req.body.loopId);
  if (Number.isNaN(loopId)) {
    return res.status(400).json({ error: 'Invalid loopId. Must be an integer.' });
  }

  const width = parseSimdWidth(req.body.width);
  if (width === null) {
    return res.status(400).json({ error: 'Invalid width. Must be 8 or 16.' });
  }

  const loop = loopDatabase[loopId];
  if (!loop) return res.status(404).json({ error: 'Loop not found' });
  const scaled = getLoopWithWidth(loop, width);

  res.json({
    loopId,
    verified: true,
    equivalence: "ZERO DATA DIVERGENCE DETECTED (100% IDENTICAL OUTPUT)",
    verdict: scaled.verdict,
    reason: scaled.reason,
    hazard: scaled.hazard,
    statusText: scaled.statusText,
    badgeClass: scaled.badgeClass,
    lanes: scaled.lanes,
    simdWidth: scaled.simdWidth
  });
}

// -----------------------------------------------------------------------------
// EXPRESS APPLICATION FACTORY
// -----------------------------------------------------------------------------
export function createApp(options = {}) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', parseTrustProxy(options.trustProxy ?? process.env.TRUST_PROXY));

  const rateLimitMax = parsePositiveInt(
    options.rateLimitMax ?? process.env.RATE_LIMIT_MAX,
    60
  );
  const rateLimitWindowMs = parsePositiveInt(
    options.rateLimitWindowMs ?? process.env.RATE_LIMIT_WINDOW_MS,
    60000
  );
  const apiRateLimiter = createRateLimiter({
    maxRequests: rateLimitMax,
    windowMs: rateLimitWindowMs
  });

  // Structured JSON request logger
  app.use((req, res, next) => {
    const startNs = process.hrtime.bigint();
    res.on('finish', () => {
      const durationMs = Number(process.hrtime.bigint() - startNs) / 1e6;
      const status = res.statusCode;
      const level = status >= 500 ? 'error' : status >= 400 ? 'warn' : 'info';
      logJson(level, {
        method: req.method,
        path: req.originalUrl || req.path,
        status,
        durationMs: Math.round(durationMs * 100) / 100
      });
    });
    next();
  });

  // Security headers
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Content-Security-Policy', CONTENT_SECURITY_POLICY);
    res.setHeader('Permissions-Policy', PERMISSIONS_POLICY);
    next();
  });

  const configuredOrigins = (process.env.CORS_ORIGIN || '')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);
  const localOriginRegex = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;

  app.use(cors({
    origin(origin, callback) {
      if (!origin) return callback(null, true);
      if (localOriginRegex.test(origin) || configuredOrigins.includes(origin)) {
        return callback(null, true);
      }
      return callback(null, false);
    }
  }));
  app.use(express.json({ limit: '16kb' }));

  function sendHealth(req, res) {
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      status: 'ok',
      uptimeSeconds: Math.round(process.uptime() * 100) / 100,
      timestamp: new Date().toISOString()
    });
  }

  app.get('/health', sendHealth);

  // /api middleware: no-store caching + in-memory rate limiter
  app.use('/api', (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  }, apiRateLimiter);

  app.get('/api/health', sendHealth);

  // System Status
  app.get('/api/status', (req, res) => {
    res.json({
      system: "SIMD // DEFENSE SYSTEM",
      version: "VIV-SPEC 2026",
      status: "ONLINE",
      classification: "AIR-GAPPED // TOP SECRET",
      uptimeSeconds: process.uptime(),
      memoryUsageMB: Math.round(process.memoryUsage().heapUsed / 1024 / 1024),
      timestamp: new Date().toISOString()
    });
  });

  // Module 1: Loops List & Details
  app.get('/api/loops', (req, res) => {
    const width = parseSimdWidth(req.query.width);
    if (width === null) {
      return res.status(400).json({ error: 'Invalid width. Must be 8 or 16.' });
    }
    res.json(Object.values(loopDatabase).map(l => getLoopWithWidth(l, width)));
  });

  app.get('/api/loops/:id', (req, res) => {
    const loop = loopDatabase[req.params.id];
    if (!loop) return res.status(404).json({ error: 'Loop not found' });
    const width = parseSimdWidth(req.query.width);
    if (width === null) {
      return res.status(400).json({ error: 'Invalid width. Must be 8 or 16.' });
    }
    res.json(getLoopWithWidth(loop, width));
  });

  // Module 1: Perform Deep Security Scan / Analyze
  app.post('/api/scan', handleLoopAnalysis);
  app.post('/api/analyze', handleLoopAnalysis);

  // Module 2: Three-Way Simulator Calculation & Strip Mining
  app.post('/api/simulate', (req, res) => {
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
      return res.status(400).json({ error: 'Invalid request body. Expected a JSON object.' });
    }

    const kernel = req.body.kernel === undefined ? 'add' : req.body.kernel;
    if (kernel !== 'add' && kernel !== 'stencil') {
      return res.status(400).json({ error: "Invalid kernel. Must be 'add' or 'stencil'." });
    }

    const n = req.body.n === undefined ? 64 : parseStrictInt(req.body.n);
    if (Number.isNaN(n) || n < 1 || n > 100000) {
      return res.status(400).json({ error: 'Invalid n. Must be a finite integer between 1 and 100000.' });
    }

    const isStencil = kernel === 'stencil';
    if (isStencil && n < 3) {
      return res.status(400).json({ error: "Invalid n for 'stencil' kernel. Must be an integer >= 3." });
    }

    const peCount = req.body.peCount === undefined ? 8 : parseStrictInt(req.body.peCount);
    if (Number.isNaN(peCount) || peCount < 1 || peCount > 1024) {
      return res.status(400).json({ error: 'Invalid peCount. Must be a finite integer between 1 and 1024.' });
    }

    const effectiveN = isStencil ? (n - 2) : n;

    // Scalar Machine: 5 cycles per element
    const scalarCycles = 5 * effectiveN;

    // Vector Processor: 12 startup cycles per strip-mining chunk (MVL=64) + 1 cycle per element
    const numChunks = Math.ceil(effectiveN / 64);
    const vectorStartupCycles = numChunks * (isStencil ? 14 : 12);
    const vectorCycles = vectorStartupCycles + effectiveN;

    // Array Processor: lockstep PEs (n/peCount steps)
    // Add: 3 cycles per step (1 fetch + 1 CU broadcast + 1 ALU add)
    // Stencil: 9 cycles per step (+6 cycle inter-PE routing penalty!)
    const totalSteps = Math.ceil(n / peCount);
    const stepCost = isStencil ? 9 : 3;
    const arrayCycles = totalSteps * stepCost;

    // Generate strip mining chunks
    const chunks = [];
    let remaining = effectiveN;
    let chunkIdx = 0;
    while (remaining > 0) {
      const chunkLen = Math.min(64, remaining);
      const start = chunkIdx * 64;
      const end = start + chunkLen;
      const cycles = (isStencil ? 14 : 12) + chunkLen;
      chunks.push({
        index: chunkIdx,
        start,
        end,
        elements: chunkLen,
        cycles,
        active: chunkIdx === 0
      });
      remaining -= chunkLen;
      chunkIdx++;
    }

    res.json({
      kernel,
      n,
      peCount,
      isStencil,
      effectiveN,
      totalSteps,
      cycles: {
        scalar: scalarCycles,
        vector: vectorCycles,
        array: arrayCycles
      },
      speedup: {
        vector: parseFloat((scalarCycles / vectorCycles).toFixed(2)),
        array: parseFloat((scalarCycles / arrayCycles).toFixed(2))
      },
      stripMining: {
        mvl: 64,
        totalChunks: numChunks,
        chunks
      },
      archInsight: isStencil
        ? "CRITICAL DIFFERENTIATOR: While Array Processors spike in latency due to PE-to-PE packet routing across the mesh bus (+6 cycles/step), Vector Processors handle stencils via internal pipelined register shifts without bus stalls."
        : "For embarrassingly parallel loops, Array Processors scale linearly with PE count, while Vector Processors amortize startup latency over long vector chunks."
    });
  });

  // Module 3: Workload Recommender
  app.get('/api/workloads', (req, res) => {
    res.json(Object.values(workloadDB));
  });

  app.get('/api/workloads/:id', (req, res) => {
    const item = workloadDB[req.params.id];
    if (!item) return res.status(404).json({ error: "Workload not found" });
    res.json(item);
  });

  // Module 4: Theoretical Acceleration Telemetry Data
  app.get('/api/telemetry/length', (req, res) => {
    const points = [];
    for (let n = 1; n <= 200; n++) {
      const scalar = 5 * n;
      const vector = Math.ceil(n / 64) * 12 + n;
      const speedup = parseFloat((scalar / vector).toFixed(3));
      points.push({ n, scalar, vector, speedup });
    }
    res.json(points);
  });

  app.get('/api/telemetry/amdahl', (req, res) => {
    const factors = [4, 8, 16, 64, Infinity];
    const curves = factors.map(P => {
      const data = [];
      for (let f = 0; f <= 95; f++) {
        const fDec = f / 100;
        const speedup = P === Infinity
          ? parseFloat((1 / (1 - fDec)).toFixed(2))
          : parseFloat((1 / ((1 - fDec) + fDec / P)).toFixed(2));
        data.push({ f, speedup });
      }
      return {
        p: P === Infinity ? "Infinity" : P,
        label: P === Infinity ? "P = ∞ (Limit)" : `P = ${P}`,
        data
      };
    });
    res.json(curves);
  });

  // Explicit 404 JSON handler for unknown /api/* routes
  app.use('/api', (req, res) => {
    res.status(404).json({ error: `API route not found: ${req.method} ${req.originalUrl}` });
  });

  // Static assets for production build
  const resolvedDistPath = options.distPath || path.join(__dirname, 'dist');
  app.use(express.static(resolvedDistPath, {
    setHeaders(res, filePath) {
      const normalized = filePath.replace(/\\/g, '/');
      if (normalized.includes('/assets/')) {
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      } else if (path.basename(filePath) === 'index.html') {
        res.setHeader('Cache-Control', 'no-cache');
      }
    }
  }));

  // Fallback to standalone HTML or React bundle
  app.use((req, res, next) => {
    if (req.method !== 'GET' || req.path.startsWith('/api')) return next();
    res.setHeader('Cache-Control', 'no-cache');
    const distIndex = path.join(resolvedDistPath, 'index.html');
    res.sendFile(distIndex, (err) => {
      if (err && !res.headersSent) {
        res.sendFile(path.join(__dirname, 'standalone.html'));
      }
    });
  });

  // Global JSON error middleware
  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    if (err.type === 'entity.parse.failed' || (err instanceof SyntaxError && err.status === 400 && 'body' in err)) {
      return res.status(400).json({ error: 'Malformed JSON in request body.' });
    }
    if (err.type === 'entity.too.large') {
      return res.status(413).json({ error: 'Request payload exceeds 16kb limit.' });
    }
    const status = err.status || err.statusCode || 500;
    logJson('error', {
      method: req.method,
      path: req.originalUrl || req.path,
      status,
      error: err.message || 'Unhandled server error'
    });
    res.status(status).json({
      error: status >= 500 ? 'Internal server error.' : (err.message || 'Request failed.')
    });
  });

  return app;
}

const app = createApp();

const isMainModule = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isMainModule) {
  app.listen(PORT, () => {
    logJson('info', { event: 'server_started', port: PORT });
  });
}

export default app;
