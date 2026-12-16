const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const SECRET = process.env.SOLVEX_SECRET || 'solvex_toan10_hk1_fullstack_secret_2026';
const SUPABASE_URL = (process.env.SUPABASE_URL || '').replace(/\/+$/, '');
const SUPABASE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const DATA_DIR = path.join(__dirname, 'data');
const DB_FILE = path.join(DATA_DIR, 'solvex_db.json');
const PUBLIC_DIR = path.join(__dirname, 'public');
const GEMINI_API_KEY = process.env.GEMINI_API_KEY || '';
const GROQ_API_KEY = process.env.GROQ_API_KEY || '';
const OPENAI_API_KEY = process.env.OPENAI_API_KEY || '';

async function askLiveAi(message, contextText, history = [], imageBase64 = '') {
  const sysPrompt = 'Bạn là SolveX AI — gia sư Toán 10 HK1 (Mệnh đề, Tập hợp, Bất phương trình, Hệ thức lượng, Vectơ, Thống kê). Trả lời ngắn gọn, dễ hiểu, từng bước rõ ràng bằng tiếng Việt.';
  const userContent = contextText
    ? `[Bài tập đang xem: ${String(contextText).slice(0, 700)}]\n\nCâu hỏi của học sinh: ${message}`
    : message;

  if (GEMINI_API_KEY) {
    const contents = (Array.isArray(history) ? history.slice(-6) : []).map(m => ({
      role: m.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: String(m.text || '').slice(0, 1000) }]
    }));
    const userParts = [{ text: userContent || 'Hãy đọc đề toán trong ảnh này và giải chi tiết từng bước.' }];
    if (imageBase64 && typeof imageBase64 === 'string') {
      const m = imageBase64.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
      if (m) userParts.push({ inlineData: { mimeType: m[1], data: m[2] } });
    }
    contents.push({ role: 'user', parts: userParts });
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=${encodeURIComponent(GEMINI_API_KEY)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: sysPrompt }] },
        contents,
        generationConfig: { temperature: 0.4, maxOutputTokens: 1024 }
      })
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data?.error?.message || `Gemini HTTP ${r.status}`);
    const reply = data?.candidates?.[0]?.content?.parts?.map(p => p.text || '').join('') || '';
    if (!reply) throw new Error('Gemini không trả về nội dung.');
    return { reply, provider: 'gemini' };
  }

  const openaiUrl = GROQ_API_KEY
    ? 'https://api.groq.com/openai/v1/chat/completions'
    : (OPENAI_API_KEY ? 'https://api.openai.com/v1/chat/completions' : '');
  const bearer = GROQ_API_KEY || OPENAI_API_KEY;
  const model = GROQ_API_KEY ? 'llama-3.3-70b-versatile' : 'gpt-4o-mini';

  if (openaiUrl && bearer) {
    const msgs = [{ role: 'system', content: sysPrompt }];
    (Array.isArray(history) ? history.slice(-6) : []).forEach(m => {
      msgs.push({ role: m.role === 'assistant' ? 'assistant' : 'user', content: String(m.text || '').slice(0, 1000) });
    });
    msgs.push({ role: 'user', content: userContent });
    const r = await fetch(openaiUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${bearer}` },
      body: JSON.stringify({ model, messages: msgs, temperature: 0.4, max_tokens: 1024 })
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data?.error?.message || `AI HTTP ${r.status}`);
    const reply = data?.choices?.[0]?.message?.content || '';
    if (!reply) throw new Error('AI không trả về nội dung.');
    return { reply, provider: GROQ_API_KEY ? 'groq' : 'openai' };
  }

  return { reply: '', fallback: true };
}

if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

// =========================================================================
// CRYPTO HELPERS (PBKDF2 Password Hash + HMAC-SHA256 Token)
// =========================================================================
function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = crypto.pbkdf2Sync(String(password), salt, 10000, 64, 'sha512').toString('hex');
  return `${salt}:${hash}`;
}

function verifyPassword(password, stored) {
  const [salt, origHash] = String(stored || '').split(':');
  if (!salt || !origHash) return false;
  const hash = crypto.pbkdf2Sync(String(password), salt, 10000, 64, 'sha512').toString('hex');
  return crypto.timingSafeEqual(Buffer.from(hash, 'hex'), Buffer.from(origHash, 'hex'));
}

function signToken(payload) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify({ ...payload, iat: Date.now() })).toString('base64url');
  const sig = crypto.createHmac('sha256', SECRET).update(`${header}.${body}`).digest('base64url');
  return `${header}.${body}.${sig}`;
}

function verifyToken(token) {
  try {
    const parts = String(token || '').split('.');
    if (parts.length !== 3) return null;
    const [header, body, sig] = parts;
    const expected = crypto.createHmac('sha256', SECRET).update(`${header}.${body}`).digest('base64url');
    if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
    return JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
}

function defaultLearningState() {
  return {
    readLessonIds: [],
    questionResults: {},
    wrongIds: [],
    bookmarkIds: [],
    examHistory: [],
    streak: 0,
    updatedAt: 0
  };
}

// =========================================================================
// PERSISTENT DATABASE (ATOMIC JSON + OPTIONAL SUPABASE REST SYNC)
// =========================================================================
function buildSeedDb() {
  const now = Date.now();
  return {
    users: {
      'gv_ha': {
        id: 'gv_ha',
        username: 'gv_ha',
        passwordHash: hashPassword('123456'),
        role: 'teacher',
        fullName: 'Cô Nguyễn Thu Hà',
        className: '',
        active: true,
        learningState: defaultLearningState(),
        lastLogin: now - 3600000,
        createdAt: now - 86400000
      },
      'hs_minhanh': {
        id: 'hs_minhanh',
        username: 'hs_minhanh',
        passwordHash: hashPassword('123456'),
        role: 'student',
        fullName: 'Nguyễn Minh Anh',
        className: '10A1',
        roomCode: 'SX-4829',
        active: true,
        learningState: defaultLearningState(),
        lastLogin: now - 120000,
        createdAt: now - 86400000
      }
    },
    rooms: {
      'SX-4829': {
        code: 'SX-4829',
        name: 'Lớp 10A1 · Ôn tập HK1',
        topic: 'Chương 3 & Chương 4 (Hệ thức lượng & Vectơ)',
        targetDiff: 'Vận dụng',
        teacherId: 'gv_ha',
        teacherName: 'Cô Nguyễn Thu Hà',
        isOpen: true,
        createdAt: now - 3600000,
        students: {
          'hs_minhanh': {
            id: 'hs_minhanh',
            name: 'Nguyễn Minh Anh',
            className: '10A1',
            status: 'Đang làm bài',
            lastActive: now - 45000,
            readCount: 11,
            totalLessons: 14,
            attempted: 86,
            correct: 74,
            lastExamScore: 8.75,
            chapterPct: { ch1: 100, ch2: 90, ch3: 75, ch4: 60, ch5: 40 },
            weakTopics: ['Tâm tỉ cự & cực trị vectơ', 'Đo đạc không gian 3D'],
            teacherNote: 'Làm tốt phần đại số, cần luyện thêm Vận dụng cao Chương 4.'
          }
        }
      }
    },
    logs: [
      { id: 'log_init_1', ts: now - 3600000, type: 'create_room', actorId: 'gv_ha', actorName: 'Cô Nguyễn Thu Hà', role: 'teacher', detail: 'Tạo phòng SX-4829' },
      { id: 'log_init_2', ts: now - 120000, type: 'login', actorId: 'hs_minhanh', actorName: 'Nguyễn Minh Anh', role: 'student', detail: 'Đăng nhập hệ thống' }
    ]
  };
}

function initDb() {
  if (fs.existsSync(DB_FILE)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
      if (!Array.isArray(parsed.logs)) parsed.logs = [];
      return parsed;
    } catch (_) {}
  }
  const seed = buildSeedDb();
  saveDb(seed);
  return seed;
}

function supabaseHeaders(extra = {}) {
  const h = { 'apikey': SUPABASE_KEY, ...extra };
  if (SUPABASE_KEY && !SUPABASE_KEY.startsWith('sb_')) {
    h['Authorization'] = `Bearer ${SUPABASE_KEY}`;
  }
  return h;
}

let supabasePushTimer = null;
function pushToSupabase(db) {
  if (!SUPABASE_URL || !SUPABASE_KEY || typeof fetch !== 'function') return;
  clearTimeout(supabasePushTimer);
  supabasePushTimer = setTimeout(async () => {
    try {
      const res = await fetch(`${SUPABASE_URL}/rest/v1/solvex_store`, {
        method: 'POST',
        headers: supabaseHeaders({
          'Content-Type': 'application/json',
          'Prefer': 'resolution=merge-duplicates'
        }),
        body: JSON.stringify({ id: 'main', payload: db, updated_at: new Date().toISOString() })
      });
      if (!res.ok) {
        console.error('Supabase sync error:', res.status, await res.text().catch(() => ''));
      }
    } catch (e) {
      console.error('Supabase sync error:', e.message);
    }
  }, 250);
}

async function hydrateFromSupabase() {
  if (!SUPABASE_URL || !SUPABASE_KEY || typeof fetch !== 'function') return;
  try {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/solvex_store?id=eq.main&select=payload`, {
      headers: supabaseHeaders()
    });
    if (res.ok) {
      const rows = await res.json();
      if (Array.isArray(rows) && rows[0]?.payload?.users) {
        const tmp = DB_FILE + '.tmp';
        fs.writeFileSync(tmp, JSON.stringify(rows[0].payload, null, 2), 'utf8');
        fs.renameSync(tmp, DB_FILE);
        console.log('Hydrated SolveX DB from Supabase.');
      } else {
        pushToSupabase(initDb());
        console.log('Initialized SolveX DB on Supabase.');
      }
    } else {
      console.error('Supabase hydrate failed:', res.status, await res.text().catch(() => ''));
    }
  } catch (e) {
    console.error('Supabase hydrate error:', e.message);
  }
}

function saveDb(db) {
  const tmp = DB_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2), 'utf8');
  fs.renameSync(tmp, DB_FILE);
  pushToSupabase(db);
}

function appendLog(db, type, actor, detail) {
  if (!Array.isArray(db.logs)) db.logs = [];
  db.logs.unshift({
    id: 'log_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
    ts: Date.now(),
    type,
    actorId: actor?.id || 'system',
    actorName: actor?.fullName || actor?.username || 'Hệ thống',
    role: actor?.role || 'system',
    detail: String(detail || '')
  });
  if (db.logs.length > 300) db.logs.length = 300;
}

// =========================================================================
// HTTP UTILITIES
// =========================================================================
const CORS_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS'
};

function sendJson(res, status, data) {
  res.writeHead(status, CORS_HEADERS);
  res.end(JSON.stringify(data));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', chunk => {
      raw += chunk;
      if (raw.length > 6e6) {
        req.destroy();
        reject(new Error('Payload too large'));
      }
    });
    req.on('end', () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        resolve({});
      }
    });
  });
}

function getAuthUser(req, db) {
  const auth = req.headers.authorization || '';
  if (!auth.startsWith('Bearer ')) return null;
  const decoded = verifyToken(auth.slice(7).trim());
  if (!decoded || !decoded.id) return null;
  const user = db.users[decoded.id];
  if (!user || user.active === false) return null;
  return user;
}

function sanitizeUser(u) {
  if (!u) return null;
  return {
    id: u.id,
    subject: u.id,
    username: u.username,
    role: u.role,
    nickname: u.fullName,
    fullName: u.fullName,
    className: u.className || '',
    roomCode: u.roomCode || '',
    active: u.active !== false,
    lastLogin: u.lastLogin || u.createdAt || null,
    createdAt: u.createdAt || null
  };
}

// =========================================================================
// SERVER ROUTER
// =========================================================================
const server = http.createServer(async (req, res) => {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, CORS_HEADERS);
    return res.end();
  }

  const urlObj = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = urlObj.pathname;

  // API ROUTES
  if (pathname.startsWith('/api/')) {
    const db = initDb();

    if (pathname === '/api/health' && req.method === 'GET') {
      return sendJson(res, 200, {
        ok: true,
        mode: SUPABASE_URL ? 'supabase+local' : 'fullstack',
        aiReady: Boolean(GEMINI_API_KEY || GROQ_API_KEY || OPENAI_API_KEY),
        users: Object.keys(db.users).length,
        rooms: Object.keys(db.rooms).length
      });
    }

    // POST /api/ai/chat (Live AI Tutor)
    if (pathname === '/api/ai/chat' && req.method === 'POST') {
      const body = await readBody(req);
      const message = String(body.message || '').trim().slice(0, 1500);
      if (!message && !body.imageBase64) return sendJson(res, 400, { error: 'Vui lòng nhập câu hỏi hoặc tải ảnh đề bài.' });
      try {
        const result = await askLiveAi(message, body.context || '', body.history || [], body.imageBase64 || '');
        return sendJson(res, 200, result);
      } catch (e) {
        return sendJson(res, 502, { error: e.message || 'Lỗi kết nối AI.' });
      }
    }

    // POST /api/auth/register
    if (pathname === '/api/auth/register' && req.method === 'POST') {
      const body = await readBody(req);
      const username = String(body.username || '').trim().toLowerCase().replace(/[^a-z0-9_.-]/g, '');
      const password = String(body.password || '');
      const fullName = String(body.fullName || '').trim();
      const role = body.role === 'teacher' ? 'teacher' : 'student';
      const className = role === 'student' ? String(body.className || '10A1').trim() : '';

      if (!username || username.length < 3) return sendJson(res, 400, { error: 'Tên đăng nhập tối thiểu 3 ký tự.' });
      if (password.length < 4) return sendJson(res, 400, { error: 'Mật khẩu tối thiểu 4 ký tự.' });
      if (!fullName) return sendJson(res, 400, { error: 'Vui lòng nhập họ và tên.' });
      if (db.users[username]) return sendJson(res, 409, { error: 'Tên đăng nhập đã tồn tại.' });

      const user = {
        id: username,
        username,
        passwordHash: hashPassword(password),
        role,
        fullName,
        className,
        roomCode: '',
        active: true,
        learningState: defaultLearningState(),
        lastLogin: Date.now(),
        createdAt: Date.now()
      };
      db.users[username] = user;
      appendLog(db, 'register', user, `Đăng ký tài khoản ${role === 'teacher' ? 'Giáo viên' : 'Học sinh'}`);
      saveDb(db);
      const token = signToken({ id: user.id, role: user.role });
      return sendJson(res, 201, { token, user: sanitizeUser(user), learningState: user.learningState });
    }

    // POST /api/auth/login
    if (pathname === '/api/auth/login' && req.method === 'POST') {
      const body = await readBody(req);
      const username = String(body.username || '').trim().toLowerCase();
      const password = String(body.password || '');
      const user = db.users[username];
      if (!user || !verifyPassword(password, user.passwordHash)) {
        appendLog(db, 'login_fail', { id: username || 'unknown', fullName: username || 'Ẩn danh', role: 'guest' }, 'Đăng nhập thất bại (sai thông tin)');
        saveDb(db);
        return sendJson(res, 401, { error: 'Sai tên đăng nhập hoặc mật khẩu.' });
      }
      if (user.active === false) {
        return sendJson(res, 403, { error: 'Tài khoản đã bị khóa.' });
      }
      user.lastLogin = Date.now();
      if (!user.learningState) user.learningState = defaultLearningState();
      appendLog(db, 'login', user, 'Đăng nhập thành công');
      saveDb(db);
      const token = signToken({ id: user.id, role: user.role });
      return sendJson(res, 200, { token, user: sanitizeUser(user), learningState: user.learningState });
    }

    // GET /api/auth/me
    if (pathname === '/api/auth/me' && req.method === 'GET') {
      const user = getAuthUser(req, db);
      if (!user) return sendJson(res, 401, { error: 'Chưa đăng nhập hoặc phiên hết hạn.' });
      return sendJson(res, 200, { user: sanitizeUser(user), learningState: user.learningState || defaultLearningState() });
    }

    // =========================================================================
    // USER MANAGEMENT (TEACHER ONLY: HS & GV)
    // =========================================================================
    if (pathname === '/api/users' && req.method === 'GET') {
      const user = getAuthUser(req, db);
      if (!user) return sendJson(res, 401, { error: 'Yêu cầu đăng nhập.' });
      if (user.role !== 'teacher') return sendJson(res, 403, { error: 'Chỉ Giáo viên mới có quyền xem danh sách tài khoản.' });
      const users = Object.values(db.users).map(sanitizeUser).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
      return sendJson(res, 200, { users });
    }

    if (pathname === '/api/users' && req.method === 'POST') {
      const user = getAuthUser(req, db);
      if (!user) return sendJson(res, 401, { error: 'Yêu cầu đăng nhập.' });
      if (user.role !== 'teacher') return sendJson(res, 403, { error: 'Chỉ Giáo viên mới có quyền tạo tài khoản.' });
      const body = await readBody(req);
      const username = String(body.username || '').trim().toLowerCase().replace(/[^a-z0-9_.-]/g, '');
      const password = String(body.password || '123456');
      const fullName = String(body.fullName || '').trim();
      const role = body.role === 'teacher' ? 'teacher' : 'student';
      const className = role === 'student' ? String(body.className || '10A1').trim() : '';

      if (!username || username.length < 3) return sendJson(res, 400, { error: 'Tên đăng nhập tối thiểu 3 ký tự.' });
      if (password.length < 4) return sendJson(res, 400, { error: 'Mật khẩu tối thiểu 4 ký tự.' });
      if (!fullName) return sendJson(res, 400, { error: 'Vui lòng nhập họ và tên.' });
      if (db.users[username]) return sendJson(res, 409, { error: 'Tên đăng nhập đã tồn tại.' });

      const created = {
        id: username,
        username,
        passwordHash: hashPassword(password),
        role,
        fullName,
        className,
        roomCode: '',
        active: true,
        learningState: defaultLearningState(),
        lastLogin: null,
        createdAt: Date.now()
      };
      db.users[username] = created;
      appendLog(db, 'create_user', user, `Tạo tài khoản ${role === 'teacher' ? 'GV' : 'HS'}: ${fullName} (${username})`);
      saveDb(db);
      return sendJson(res, 201, { user: sanitizeUser(created) });
    }

    const userMatch = pathname.match(/^\/api\/users\/([^/]+)$/);
    if (userMatch) {
      const actor = getAuthUser(req, db);
      if (!actor) return sendJson(res, 401, { error: 'Yêu cầu đăng nhập.' });
      if (actor.role !== 'teacher') return sendJson(res, 403, { error: 'Chỉ Giáo viên mới có quyền quản lý tài khoản.' });
      const targetId = decodeURIComponent(userMatch[1]);
      const target = db.users[targetId];
      if (!target) return sendJson(res, 404, { error: 'Không tìm thấy tài khoản.' });

      if (req.method === 'PATCH') {
        const body = await readBody(req);
        if (body.fullName !== undefined) target.fullName = String(body.fullName).trim() || target.fullName;
        if (body.className !== undefined) target.className = String(body.className).trim();
        if (body.role === 'teacher' || body.role === 'student') {
          if (target.id === actor.id && body.role !== actor.role) {
            return sendJson(res, 400, { error: 'Không thể tự hạ quyền tài khoản đang đăng nhập.' });
          }
          target.role = body.role;
        }
        if (typeof body.active === 'boolean') {
          if (target.id === actor.id && body.active === false) {
            return sendJson(res, 400, { error: 'Không thể tự khóa tài khoản đang đăng nhập.' });
          }
          target.active = body.active;
        }
        if (body.newPassword && String(body.newPassword).length >= 4) {
          target.passwordHash = hashPassword(String(body.newPassword));
        }
        appendLog(db, 'update_user', actor, `Cập nhật tài khoản ${target.username}`);
        saveDb(db);
        return sendJson(res, 200, { user: sanitizeUser(target) });
      }

      if (req.method === 'DELETE') {
        if (target.id === actor.id) return sendJson(res, 400, { error: 'Không thể tự xóa tài khoản đang đăng nhập.' });
        delete db.users[targetId];
        Object.values(db.rooms).forEach(r => { if (r.students && r.students[targetId]) delete r.students[targetId]; });
        appendLog(db, 'delete_user', actor, `Xóa tài khoản ${target.fullName} (${target.username})`);
        saveDb(db);
        return sendJson(res, 200, { ok: true });
      }
    }

    // =========================================================================
    // ACTIVITY LOGS
    // =========================================================================
    if (pathname === '/api/logs' && req.method === 'GET') {
      const user = getAuthUser(req, db);
      if (!user) return sendJson(res, 401, { error: 'Yêu cầu đăng nhập.' });
      const logs = user.role === 'teacher'
        ? (db.logs || []).slice(0, 120)
        : (db.logs || []).filter(l => l.actorId === user.id).slice(0, 60);
      return sendJson(res, 200, { logs });
    }

    // =========================================================================
    // Z-ROOM ROUTES
    // =========================================================================
    if (pathname === '/api/rooms' && req.method === 'GET') {
      const user = getAuthUser(req, db);
      if (!user) return sendJson(res, 401, { error: 'Yêu cầu đăng nhập.' });
      const list = Object.values(db.rooms).filter(r => {
        if (user.role === 'teacher') return r.teacherId === user.id || r.code === 'SX-4829';
        return r.isOpen || r.code === user.roomCode;
      });
      return sendJson(res, 200, { rooms: list });
    }

    if (pathname === '/api/rooms' && req.method === 'POST') {
      const user = getAuthUser(req, db);
      if (!user) return sendJson(res, 401, { error: 'Yêu cầu đăng nhập.' });
      if (user.role !== 'teacher') return sendJson(res, 403, { error: 'Chỉ Giáo viên mới có quyền tạo phòng Z-Room.' });
      const body = await readBody(req);
      const code = 'SX-' + Math.floor(1000 + Math.random() * 9000);
      const room = {
        code,
        name: String(body.name || `Lớp 10 · ${user.fullName}`).trim(),
        topic: String(body.topic || 'Ôn tập tổng hợp HK1').trim(),
        targetDiff: String(body.targetDiff || 'Vận dụng'),
        teacherId: user.id,
        teacherName: user.fullName,
        isOpen: true,
        createdAt: Date.now(),
        students: {}
      };
      db.rooms[code] = room;
      appendLog(db, 'create_room', user, `Tạo phòng ${code}: ${room.name}`);
      saveDb(db);
      return sendJson(res, 201, { room });
    }

    const roomMatch = pathname.match(/^\/api\/rooms\/([A-Za-z0-9-]+)(?:\/(.*))?$/);
    if (roomMatch) {
      const user = getAuthUser(req, db);
      if (!user) return sendJson(res, 401, { error: 'Yêu cầu đăng nhập.' });
      const code = roomMatch[1].toUpperCase();
      const sub = roomMatch[2] || '';
      const room = db.rooms[code];
      if (!room) return sendJson(res, 404, { error: `Không tìm thấy phòng ${code}.` });

      if (sub === 'join' && req.method === 'POST') {
        if (!room.isOpen) return sendJson(res, 403, { error: `Phòng ${code} hiện đang đóng.` });
        user.roomCode = code;
        if (!room.students[user.id]) {
          room.students[user.id] = {
            id: user.id,
            name: user.fullName,
            className: user.className || '10A1',
            status: 'Đang online',
            lastActive: Date.now(),
            readCount: 0,
            totalLessons: 14,
            attempted: 0,
            correct: 0,
            lastExamScore: null,
            chapterPct: { ch1: 0, ch2: 0, ch3: 0, ch4: 0, ch5: 0 },
            weakTopics: [],
            teacherNote: ''
          };
        }
        appendLog(db, 'join_room', user, `Vào phòng ${code}`);
        saveDb(db);
        return sendJson(res, 200, { room, user: sanitizeUser(user) });
      }

      if (sub === 'toggle' && req.method === 'PATCH') {
        if (user.role !== 'teacher') return sendJson(res, 403, { error: 'Chỉ Giáo viên mới có quyền đóng/mở phòng.' });
        room.isOpen = !room.isOpen;
        appendLog(db, 'toggle_room', user, `${room.isOpen ? 'Mở' : 'Đóng'} phòng ${code}`);
        saveDb(db);
        return sendJson(res, 200, { room });
      }

      const noteMatch = sub.match(/^students\/([^/]+)\/note$/);
      if (noteMatch && req.method === 'POST') {
        if (user.role !== 'teacher') return sendJson(res, 403, { error: 'Chỉ Giáo viên mới có quyền gửi nhận xét.' });
        const studentId = decodeURIComponent(noteMatch[1]);
        if (!room.students[studentId]) return sendJson(res, 404, { error: 'Không tìm thấy học sinh trong phòng.' });
        const body = await readBody(req);
        room.students[studentId].teacherNote = String(body.note || '').trim();
        appendLog(db, 'teacher_note', user, `Nhận xét ${room.students[studentId].name} (${code})`);
        saveDb(db);
        return sendJson(res, 200, { student: room.students[studentId] });
      }

      const kickMatch = sub.match(/^students\/([^/]+)$/);
      if (kickMatch && req.method === 'DELETE') {
        if (user.role !== 'teacher') return sendJson(res, 403, { error: 'Chỉ Giáo viên mới có quyền xóa học sinh khỏi phòng.' });
        const studentId = decodeURIComponent(kickMatch[1]);
        const stuName = room.students[studentId]?.name || studentId;
        if (room.students[studentId]) delete room.students[studentId];
        if (db.users[studentId] && db.users[studentId].roomCode === code) db.users[studentId].roomCode = '';
        appendLog(db, 'kick_student', user, `Xóa ${stuName} khỏi phòng ${code}`);
        saveDb(db);
        return sendJson(res, 200, { room });
      }

      if (sub === '' && req.method === 'GET') {
        return sendJson(res, 200, { room });
      }
    }

    // GET /api/progress/me (Cross-device full learning state fetch)
    if (pathname === '/api/progress/me' && req.method === 'GET') {
      const user = getAuthUser(req, db);
      if (!user) return sendJson(res, 401, { error: 'Yêu cầu đăng nhập.' });
      return sendJson(res, 200, { learningState: user.learningState || defaultLearningState() });
    }

    // POST /api/progress/sync (Cross-device full per-question + room progress sync)
    if (pathname === '/api/progress/sync' && req.method === 'POST') {
      const user = getAuthUser(req, db);
      if (!user) return sendJson(res, 401, { error: 'Yêu cầu đăng nhập.' });
      const body = await readBody(req);

      if (body.learningState && typeof body.learningState === 'object') {
        const ls = body.learningState;
        user.learningState = {
          readLessonIds: Array.isArray(ls.readLessonIds) ? ls.readLessonIds : [],
          questionResults: (ls.questionResults && typeof ls.questionResults === 'object') ? ls.questionResults : {},
          wrongIds: Array.isArray(ls.wrongIds) ? ls.wrongIds : [],
          bookmarkIds: Array.isArray(ls.bookmarkIds) ? ls.bookmarkIds : [],
          examHistory: Array.isArray(ls.examHistory) ? ls.examHistory : [],
          streak: Number(ls.streak || 0),
          updatedAt: Date.now()
        };
      }

      const code = String(body.roomCode || user.roomCode || '').toUpperCase();
      const room = code ? db.rooms[code] : null;
      let studentRec = null;
      if (room) {
        const prev = room.students[user.id] || {};
        studentRec = {
          id: user.id,
          name: user.fullName,
          className: user.className || '10A1',
          status: 'Đang online',
          lastActive: Date.now(),
          readCount: Number(body.readCount || 0),
          totalLessons: Number(body.totalLessons || 14),
          attempted: Number(body.attempted || 0),
          correct: Number(body.correct || 0),
          lastExamScore: body.lastExamScore !== undefined ? body.lastExamScore : (prev.lastExamScore ?? null),
          chapterPct: body.chapterPct || prev.chapterPct || {},
          weakTopics: Array.isArray(body.weakTopics) ? body.weakTopics : (prev.weakTopics || []),
          teacherNote: prev.teacherNote || ''
        };
        room.students[user.id] = studentRec;
      }
      saveDb(db);
      return sendJson(res, 200, { ok: true, student: studentRec, learningState: user.learningState });
    }

    return sendJson(res, 404, { error: 'API endpoint không tồn tại.' });
  }

  // STATIC FRONTEND SERVING
  let filePath = path.join(PUBLIC_DIR, pathname === '/' ? 'index.html' : pathname);
  if (!filePath.startsWith(PUBLIC_DIR) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    filePath = path.join(PUBLIC_DIR, 'index.html');
  }
  const ext = path.extname(filePath).toLowerCase();
  const mime = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript', '.css': 'text/css', '.json': 'application/json' }[ext] || 'application/octet-stream';
  res.writeHead(200, { 'Content-Type': mime });
  fs.createReadStream(filePath).pipe(res);
});

hydrateFromSupabase().finally(() => {
  server.listen(PORT, () => {
    console.log(`SolveX Fullstack Server running at http://localhost:${PORT}`);
  });
});
