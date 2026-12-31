const fs = require('fs');
const path = require('path');
const dotenv = require('dotenv');
const { MongoClient } = require('mongodb');

dotenv.config({ path: path.join(__dirname, '.env') });

const MONGODB_URI = process.env.MONGODB_URI;
const MONGODB_DB = process.env.MONGODB_DB || 'sa_field_tools';
const sampleDir = path.join(__dirname, 'sample-data');
const collections = ['tools', 'reviews', 'featured', 'usage', 'settings', 'tags'];

async function loadCollection(db, name) {
  const file = path.join(sampleDir, `${name}.json`);
  const documents = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!Array.isArray(documents) || documents.some(document => !document.id)) {
    throw new Error(`${name}.json must be an array of documents with an id.`);
  }
  const collection = db.collection(name);
  await collection.createIndex({ id: 1 }, { unique: true });
  const operations = documents.map(document => ({
    replaceOne: {
      filter: { id: document.id },
      replacement: document,
      upsert: true,
    },
  }));
  const result = await collection.bulkWrite(operations);
  return { name, documents: documents.length, upserted: result.upsertedCount, modified: result.modifiedCount };
}

async function main() {
  if (!MONGODB_URI) {
    throw new Error('Set MONGODB_URI in .env before loading sample data.');
  }
  const client = new MongoClient(MONGODB_URI);
  await client.connect();
  try {
    const db = client.db(MONGODB_DB);
    const results = [];
    for (const name of collections) results.push(await loadCollection(db, name));
    console.log(`Loaded sample data into ${MONGODB_DB}`);
    results.forEach(result => {
      console.log(`${result.name}: ${result.documents} documents, ${result.upserted} inserted, ${result.modified} replaced`);
    });
  } finally {
    await client.close();
  }
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
