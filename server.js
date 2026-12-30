const path = require('path');
const express = require('express');
const dotenv = require('dotenv');
const { MongoClient } = require('mongodb');

dotenv.config({ path: process.env.PORTAL_ENV_FILE || path.join(__dirname, '.env') });

const PORT = Number(process.env.PORT) || 3000;
const MONGODB_URI = String(process.env.MONGODB_URI || '').trim();
const MONGODB_DB = String(process.env.MONGODB_DB || '').trim() || 'sa_field_tools';
const publicDir = path.join(__dirname, 'public');
const pageFile = path.join(publicDir, 'index.html');

const app = express();
app.use(express.json({ limit: '2mb' }));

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

function withoutMongoId(document) {
  if (!document) return document;
  const { _id, ...record } = document;
  return record;
}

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

app.get('/api/catalog', requireDb, async (request, response, next) => {
  try {
    const [tools, reviews, feedback] = await Promise.all([
      db.collection('tools').find({}, { projection: { _id: 0 } }).toArray(),
      db.collection('reviews').find({}, { projection: { _id: 0 } }).toArray(),
      db.collection('feedback').find({}, { projection: { _id: 0 } }).toArray(),
    ]);
    response.json({ tools, reviews, feedback });
  } catch (error) {
    next(error);
  }
});

app.post('/api/tools', requireDb, async (request, response, next) => {
  try {
    const tool = request.body || {};
    const id = cleanId(tool.id);
    if (!id || !String(tool.title || '').trim()) {
      response.status(400).json({ error: 'A tool id and title are required.' });
      return;
    }
    const record = { ...tool, id, updatedAt: new Date().toISOString() };
    delete record._id;
    await db.collection('tools').updateOne({ id }, { $set: record }, { upsert: true });
    response.json({ ok: true, tool: record });
  } catch (error) {
    next(error);
  }
});

app.delete('/api/tools', requireDb, async (request, response, next) => {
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

app.put('/api/reviews/:id', requireDb, async (request, response, next) => {
  try {
    const id = cleanId(request.params.id);
    const review = request.body || {};
    if (!id) {
      response.status(400).json({ error: 'A review id is required.' });
      return;
    }
    const record = { ...review, id, updatedAt: new Date().toISOString() };
    delete record._id;
    await db.collection('reviews').updateOne({ id }, { $set: record }, { upsert: true });
    response.json({ ok: true, review: record });
  } catch (error) {
    next(error);
  }
});

app.post('/api/feedback', requireDb, async (request, response, next) => {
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

app.get('/', (request, response) => {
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
    db.collection('feedback').createIndex({ id: 1 }, { unique: true }),
    db.collection('feedback').createIndex({ toolId: 1 }),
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
