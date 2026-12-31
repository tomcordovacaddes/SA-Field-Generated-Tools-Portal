const crypto = require('crypto');
const path = require('path');
const express = require('express');
const dotenv = require('dotenv');
const session = require('express-session');
const passport = require('passport');
const LocalStrategy = require('passport-local').Strategy;
const bcrypt = require('bcryptjs');
const { MongoClient } = require('mongodb');

dotenv.config({ path: process.env.PORTAL_ENV_FILE || path.join(__dirname, '.env') });
const { VECTOR_INDEX_NAME, embedTexts, toolFullDescription } = require('./lib/embeddings');

const PORT = Number(process.env.PORT) || 3000;
const MONGODB_URI = String(process.env.MONGODB_URI || '').trim();
const MONGODB_DB = String(process.env.MONGODB_DB || '').trim() || 'sa_field_tools';
const SESSION_SECRET = String(process.env.SESSION_SECRET || '').trim() || 'sa-field-tools-local-session';
const publicDir = path.join(__dirname, 'public');
const pageFile = path.join(publicDir, 'index.html');

const app = express();
app.use(express.json({ limit: '2mb' }));
app.use(session({
  secret: SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  cookie: { httpOnly: true, sameSite: 'lax', maxAge: 7 * 24 * 60 * 60 * 1000 },
}));
app.use(passport.initialize());
app.use(passport.session());

let db = null;
let mongoStatus = 'not_specified';
let mongoError = '';

function requireDb(request, response, next) {
  if (!db) {
    response.status(503).json({
      error: mongoError || 'MongoDB is not connected. Set MONGODB_URI and restart the portal backend.',
    });
    return;
  }
  next();
}

function cleanId(value) {
  const id = String(value || '').trim();
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(id)) return '';
  return id;
}

function tagKey(value) {
  return String(value || '').replace(/^#+/, '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

function tagLabel(value) {
  const key = tagKey(value);
  return key ? `#${key}` : '';
}

function tagId(value) {
  const key = tagKey(value);
  return key ? `tag-${key}`.slice(0, 80) : '';
}

function tagPath(value) {
  return tagKey(value);
}

function withoutMongoId(document) {
  if (!document) return document;
  const { _id, ...record } = document;
  return record;
}

function publicProfile(user) {
  if (!user) return null;
  const permissions = Array.isArray(user.permissions) ? user.permissions : ['user'];
  return { id: user.id, name: user.name, email: user.email, role: user.role || 'user', status: user.status || 'unverified', permissions };
}

function hasAdminPermission(user) {
  const permissions = user && Array.isArray(user.permissions) ? user.permissions : [];
  return permissions.some(permission => String(permission).toLowerCase() === 'admin');
}

function requireAdmin(request, response, next) {
  if (request.isAuthenticated && request.isAuthenticated() && hasAdminPermission(request.user)) {
    next();
    return;
  }
  response.status(403).json({ error: 'Admin permission is required.' });
}

function requireUser(request, response, next) {
  if (request.isAuthenticated && request.isAuthenticated() && request.user && request.user.status === 'verified') {
    next();
    return;
  }
  response.status(401).json({ error: 'Sign in to continue.' });
}

function codesMatch(entered, stored) {
  const left = Buffer.from(String(entered || ''));
  const right = Buffer.from(String(stored || ''));
  return left.length === right.length && left.length > 0 && crypto.timingSafeEqual(left, right);
}

passport.use(new LocalStrategy({ usernameField: 'email', passwordField: 'password' }, async (email, password, done) => {
  try {
    if (!db) return done(null, false, { message: 'MongoDB is not connected.' });
    const user = await db.collection('users').findOne({ email: String(email || '').trim().toLowerCase() });
    if (!user) return done(null, false, { message: 'Email or password is incorrect.' });
    const match = await bcrypt.compare(String(password || ''), user.passwordHash || '');
    if (!match) return done(null, false, { message: 'Email or password is incorrect.' });
    return done(null, user);
  } catch (error) {
    return done(error);
  }
}));

passport.serializeUser((user, done) => done(null, user.id));
passport.deserializeUser(async (id, done) => {
  try {
    if (!db) return done(null, false);
    const user = await db.collection('users').findOne({ id }, { projection: { passwordHash: 0, verificationCode: 0 } });
    done(null, user || false);
  } catch (error) {
    done(error);
  }
});

app.get('/api/health', (request, response) => {
  response.json({
    ok: true,
    mongo: {
      connected: Boolean(db),
      status: mongoStatus,
      configured: Boolean(MONGODB_URI),
      database: MONGODB_DB,
      error: mongoError,
    },
  });
});

app.get('/api/me', (request, response) => {
  const user = request.isAuthenticated() && request.user && request.user.status === 'verified' ? request.user : null;
  response.json({ user: user ? publicProfile(user) : null });
});

app.post('/api/register', requireDb, async (request, response, next) => {
  try {
    const name = String(request.body && request.body.name || '').trim();
    const email = String(request.body && request.body.email || '').trim().toLowerCase();
    const password = String(request.body && request.body.password || '');
    if (name.length < 2 || name.length > 80) {
      response.status(400).json({ error: 'Enter a name between 2 and 80 characters.' });
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      response.status(400).json({ error: 'Enter a valid email address.' });
      return;
    }
    if (password.length < 8) {
      response.status(400).json({ error: 'Use a password of at least 8 characters.' });
      return;
    }
    const existing = await db.collection('users').findOne({ email });
    if (existing) {
      response.status(409).json({ error: 'An account with that email already exists. Sign in instead.' });
      return;
    }
    const user = {
      id: `user-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      name,
      email,
      passwordHash: await bcrypt.hash(password, 10),
      role: 'user',
      permissions: ['user'],
      status: 'unverified',
      verificationCode: crypto.randomInt(0, 1000000).toString().padStart(6, '0'),
      createdAt: new Date().toISOString(),
    };
    await db.collection('users').insertOne(user);
    request.session.pendingVerificationId = user.id;
    response.status(201).json({ verificationRequired: true });
  } catch (error) {
    next(error);
  }
});

app.post('/api/login', (request, response, next) => {
  passport.authenticate('local', (error, user, info) => {
    if (error) return next(error);
    if (!user) {
      response.status(401).json({ error: info && info.message || 'Email or password is incorrect.' });
      return;
    }
    if (user.status === 'verified') {
      delete request.session.pendingVerificationId;
      request.login(user, loginError => {
        if (loginError) return next(loginError);
        response.json({ user: publicProfile(user) });
      });
      return;
    }
    const sendChallenge = () => {
      request.session.pendingVerificationId = user.id;
      response.json({ verificationRequired: true });
    };
    if (request.isAuthenticated && request.isAuthenticated()) {
      request.logout(logoutError => {
        if (logoutError) return next(logoutError);
        sendChallenge();
      });
      return;
    }
    sendChallenge();
  })(request, response, next);
});

app.post('/api/verify', requireDb, async (request, response, next) => {
  try {
    const id = request.session && request.session.pendingVerificationId;
    const code = String(request.body && request.body.code || '').trim();
    if (!id) {
      response.status(401).json({ error: 'Sign in before entering a verification code.' });
      return;
    }
    if (!/^\d{6}$/.test(code)) {
      response.status(400).json({ error: 'Enter the 6-digit verification code.' });
      return;
    }
    const user = await db.collection('users').findOne({ id });
    if (!user || user.status === 'verified') {
      response.status(401).json({ error: 'Sign in before entering a verification code.' });
      return;
    }
    if (!codesMatch(code, user.verificationCode)) {
      response.status(401).json({ error: 'Verification code does not match.' });
      return;
    }
    const verifiedAt = new Date().toISOString();
    await db.collection('users').updateOne({ id }, { $set: { status: 'verified', verifiedAt }, $unset: { verificationCode: '' } });
    delete request.session.pendingVerificationId;
    const verifiedUser = { ...user, status: 'verified', verifiedAt };
    delete verifiedUser.verificationCode;
    delete verifiedUser.passwordHash;
    request.login(verifiedUser, error => {
      if (error) return next(error);
      response.json({ user: publicProfile(verifiedUser) });
    });
  } catch (error) {
    next(error);
  }
});

app.post('/api/logout', (request, response, next) => {
  request.logout(error => {
    if (error) return next(error);
    request.session.destroy(() => response.json({ ok: true }));
  });
});

app.get('/api/catalog', requireDb, requireUser, async (request, response, next) => {
  try {
    const [tools, reviews, feedback, tags] = await Promise.all([
      db.collection('tools').find({}, { projection: { _id: 0 } }).toArray(),
      db.collection('reviews').find({}, { projection: { _id: 0 } }).toArray(),
      db.collection('feedback').find({}, { projection: { _id: 0 } }).toArray(),
      db.collection('tags').find({}, { projection: { _id: 0 } }).toArray(),
    ]);
    response.json({ tools, reviews, feedback, tags });
  } catch (error) {
    next(error);
  }
});

app.post('/api/tags', requireDb, requireUser, async (request, response, next) => {
  try {
    const body = request.body || {};
    const key = tagKey(body.key || body.label);
    const id = tagId(key);
    if (!key || !id) {
      response.status(400).json({ error: 'A tag label is required.' });
      return;
    }
    const existing = await db.collection('tags').findOne({ key }, { projection: { _id: 0 } });
    if (existing) {
      response.json({ ok: true, tag: existing, created: false });
      return;
    }
    const label = tagLabel(key);
    const event = /hackathon/i.test(label) && body.event === true;
    const record = {
      id,
      key,
      label,
      path: tagPath(label),
      event,
      private: false,
      ownerId: '',
      source: 'upload',
      createdAt: new Date().toISOString(),
    };
    await db.collection('tags').insertOne(record);
    response.status(201).json({ ok: true, tag: record, created: true });
  } catch (error) {
    if (error && error.code === 11000) {
      const existing = await db.collection('tags').findOne({ key: tagKey(request.body && (request.body.key || request.body.label)) }, { projection: { _id: 0 } });
      if (existing) {
        response.json({ ok: true, tag: existing, created: false });
        return;
      }
    }
    next(error);
  }
});

app.post('/api/tools', requireDb, requireUser, async (request, response, next) => {
  try {
    const tool = request.body || {};
    const id = cleanId(tool.id);
    if (!id || !String(tool.title || '').trim()) {
      response.status(400).json({ error: 'A tool id and title are required.' });
      return;
    }
    const record = { ...tool, id, fullDescription: toolFullDescription(tool), updatedAt: new Date().toISOString() };
    delete record._id;
    await db.collection('tools').updateOne({ id }, { $set: record }, { upsert: true });
    response.json({ ok: true, tool: record });
  } catch (error) {
    next(error);
  }
});

app.delete('/api/tools', requireDb, requireUser, async (request, response, next) => {
  try {
    const ids = Array.isArray(request.body && request.body.ids)
      ? request.body.ids.map(cleanId).filter(Boolean)
      : [];
    if (!ids.length) {
      response.status(400).json({ error: 'Provide tool ids to delete.' });
      return;
    }
    const result = await db.collection('tools').deleteMany({ id: { $in: ids } });
    response.json({ ok: true, deleted: result.deletedCount });
  } catch (error) {
    next(error);
  }
});

app.post('/api/feedback/:id/review', requireDb, requireAdmin, async (request, response, next) => {
  try {
    const feedbackId = cleanId(request.params.id);
    const feedback = feedbackId ? await db.collection('feedback').findOne({ id: feedbackId }) : null;
    if (!feedback) {
      response.status(404).json({ error: 'Feedback was not found.' });
      return;
    }
    const existing = await db.collection('reviews').findOne({ feedbackId });
    if (existing) {
      response.json({ ok: true, review: withoutMongoId(existing), created: false });
      return;
    }
    const rating = Number(feedback.rating);
    const review = {
      id: `review-${feedbackId}`,
      source: 'feedback',
      status: 'Draft',
      signal: 'Draft',
      feedbackId,
      toolId: feedback.toolId,
      title: feedback.toolTitle || '',
      userId: feedback.userId || '',
      adminUserId: request.user.id,
      comment: String(feedback.comment || '').slice(0, 1000),
      rating: rating >= 1 && rating <= 5 ? rating : null,
      creator: feedback.name || '',
      uploaded: feedback.date || new Date().toISOString().slice(0, 10),
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    await db.collection('reviews').insertOne(review);
    response.status(201).json({ ok: true, review: withoutMongoId(review), created: true });
  } catch (error) {
    next(error);
  }
});

async function publishedToolRating(toolId) {
  const published = await db.collection('reviews').find({ toolId, source: 'feedback', status: 'Published' }).toArray();
  const ratings = published.map(review => Number(review.rating)).filter(rating => rating >= 1 && rating <= 5);
  const average = ratings.length ? Math.round((ratings.reduce((sum, rating) => sum + rating, 0) / ratings.length) * 100) / 100 : 0;
  return { reviews: ratings.length, rating: average };
}

app.post('/api/reviews/:id/publish', requireDb, requireAdmin, async (request, response, next) => {
  try {
    const id = cleanId(request.params.id);
    const review = id ? await db.collection('reviews').findOne({ id }) : null;
    if (!review || review.source !== 'feedback') {
      response.status(404).json({ error: 'A feedback review draft was not found.' });
      return;
    }
    const comment = String(request.body && request.body.comment || review.comment || '').trim();
    const rating = Number(request.body && request.body.rating);
    if (!comment || !(rating >= 1 && rating <= 5)) {
      response.status(400).json({ error: 'A comment and a rating from 1 to 5 are required.' });
      return;
    }
    const toolId = cleanId(review.toolId);
    const tool = toolId ? await db.collection('tools').findOne({ id: toolId }) : null;
    if (!tool) {
      response.status(404).json({ error: 'The reviewed tool was not found.' });
      return;
    }
    const publishedReview = {
      ...withoutMongoId(review),
      comment: comment.slice(0, 1000),
      rating,
      status: 'Published',
      signal: 'Published',
      adminUserId: request.user.id,
      publishedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    await db.collection('reviews').updateOne({ id }, { $set: publishedReview });
    if (review.feedbackId) {
      await db.collection('feedback').updateOne({ id: review.feedbackId }, { $set: { status: 'Published', updatedAt: new Date().toISOString() } });
    }
    const summary = await publishedToolRating(toolId);
    await db.collection('tools').updateOne({ id: toolId }, { $set: { rating: summary.rating, reviews: summary.reviews, updatedAt: new Date().toISOString() } });
    const updatedTool = await db.collection('tools').findOne({ id: toolId }, { projection: { _id: 0 } });
    const updatedFeedback = review.feedbackId ? await db.collection('feedback').findOne({ id: review.feedbackId }, { projection: { _id: 0 } }) : null;
    response.json({ ok: true, review: publishedReview, tool: updatedTool, feedback: updatedFeedback });
  } catch (error) {
    next(error);
  }
});

app.put('/api/reviews/:id', requireDb, requireUser, async (request, response, next) => {
  try {
    const id = cleanId(request.params.id);
    const review = request.body || {};
    if (!id) {
      response.status(400).json({ error: 'A review id is required.' });
      return;
    }
    const record = { ...review, id, userId: String(review.userId || request.user.id), updatedAt: new Date().toISOString() };
    delete record._id;
    await db.collection('reviews').updateOne({ id }, { $set: record }, { upsert: true });
    response.json({ ok: true, review: record });
  } catch (error) {
    next(error);
  }
});

app.post('/api/feedback', requireDb, requireUser, async (request, response, next) => {
  try {
    const item = request.body || {};
    const id = cleanId(item.id);
    if (!id || !cleanId(item.toolId) || !String(item.comment || '').trim()) {
      response.status(400).json({ error: 'Feedback needs an id, tool id, and comment.' });
      return;
    }
    const record = {
      ...item,
      id,
      toolId: cleanId(item.toolId),
      userId: request.user.id,
      comment: String(item.comment).slice(0, 1000),
      updatedAt: new Date().toISOString(),
    };
    delete record._id;
    await db.collection('feedback').updateOne({ id }, { $set: record }, { upsert: true });
    response.json({ ok: true, feedback: record });
  } catch (error) {
    next(error);
  }
});

function composeChatResponse(query, results) {
  // LLM entry point. A later model call should turn the query and ranked tools into the reply.
  return 'These are the most relevant results based on the scenario you described:';
}

app.post('/api/chat-search', requireDb, requireUser, async (request, response, next) => {
  try {
    const query = String(request.body && request.body.query || '').trim();
    if (!query) {
      response.status(400).json({ error: 'Describe what you are looking for.' });
      return;
    }
    if (query.length > 1000) {
      response.status(400).json({ error: 'Keep the search description to 1000 characters.' });
      return;
    }
    const [queryVector] = await embedTexts([query], 'query');
    const results = await db.collection('tools').aggregate([
      { $vectorSearch: {
        index: VECTOR_INDEX_NAME,
        path: 'embedding',
        queryVector,
        numCandidates: 40,
        limit: 9,
        filter: { isOldVersion: { $ne: true } },
      } },
      { $addFields: { score: { $meta: 'vectorSearchScore' } } },
      { $project: { _id: 0, embedding: 0, embeddingTextHash: 0, embeddingModel: 0, fullDescription: 0 } },
    ]).toArray();
    response.json({ message: composeChatResponse(query, results), results });
  } catch (error) {
    if (error.message && /VOYAGE_API_KEY|Voyage|vectorSearch|tools_vector_index/i.test(error.message)) {
      response.status(503).json({ error: error.message });
      return;
    }
    next(error);
  }
});

function publicTool(tool) {
  const record = withoutMongoId(tool);
  delete record.embedding;
  delete record.embeddingTextHash;
  delete record.embeddingModel;
  delete record.fullDescription;
  return record;
}

app.get('/api/events/:path', requireDb, async (request, response, next) => {
  try {
    const path = tagPath(request.params.path);
    const tag = path && await db.collection('tags').findOne({ path }, { projection: { _id: 0, embedding: 0 } });
    if (!tag || tag.private || !tag.event) {
      response.status(404).json({ error: 'This event page is not available.' });
      return;
    }
    const tools = (await db.collection('tools').find({ isOldVersion: { $ne: true } }, { projection: { _id: 0 } }).toArray())
      .filter(tool => {
        const values = [...(Array.isArray(tool.tags) ? tool.tags : []), tool.category, ...(Array.isArray(tool.categories) ? tool.categories : [])];
        return values.some(value => tagKey(value) === tag.key);
      })
      .map(publicTool);
    const toolIds = new Set(tools.map(tool => tool.id));
    const reviews = (await db.collection('reviews').find({ status: 'Published', source: 'feedback' }, { projection: { _id: 0 } }).toArray())
      .filter(review => toolIds.has(review.toolId));
    response.json({
      tag: { label: tag.label, path: tag.path },
      tools,
      reviews,
    });
  } catch (error) {
    next(error);
  }
});

app.get('/', (request, response) => {
  response.sendFile(pageFile);
});
app.get(/^\/(?!api\/|portal\.js$)([A-Za-z0-9_-]+)$/, (request, response) => {
  response.sendFile(pageFile);
});
app.use(express.static(publicDir, { index: false }));

app.use((error, request, response, next) => {
  console.error(error);
  response.status(500).json({ error: 'The portal backend could not complete that request.' });
});

async function connectMongo() {
  if (!MONGODB_URI) {
    mongoStatus = 'not_specified';
    mongoError = 'No database connection string is set in .env.';
    console.error('No MONGODB_URI in .env. The portal will use sample data.');
    return;
  }
  const client = new MongoClient(MONGODB_URI);
  await client.connect();
  db = client.db(MONGODB_DB);
  await Promise.all([
    db.collection('tools').createIndex({ id: 1 }, { unique: true }),
    db.collection('reviews').createIndex({ id: 1 }, { unique: true }),
    db.collection('reviews').createIndex({ feedbackId: 1 }, { unique: true, sparse: true }),
    db.collection('feedback').createIndex({ id: 1 }, { unique: true }),
    db.collection('feedback').createIndex({ toolId: 1 }),
    db.collection('users').createIndex({ id: 1 }, { unique: true }),
    db.collection('users').createIndex({ email: 1 }, { unique: true }),
    db.collection('tags').createIndex({ id: 1 }, { unique: true }),
    db.collection('tags').createIndex({ key: 1 }, { unique: true }),
    db.collection('tags').createIndex({ path: 1 }, { unique: true }),
  ]);
  mongoStatus = 'connected';
  mongoError = '';
  console.log(`Connected to MongoDB database ${MONGODB_DB}`);
}

async function start() {
  try {
    await connectMongo();
  } catch (error) {
    db = null;
    mongoStatus = 'failed';
    mongoError = error.message;
    console.error(`MongoDB connection failed: ${error.message}`);
    console.error('The portal page will still load. Set MONGODB_URI to a reachable MongoDB deployment and restart.');
  }
  app.listen(PORT, () => {
    console.log(`SA Field Tools portal listening on http://127.0.0.1:${PORT}`);
  });
}

start();
