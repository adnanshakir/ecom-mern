import { MongoMemoryReplSet } from "mongodb-memory-server";

export default async function setup() {
  const replicaSet = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  globalThis.fibioJestReplicaSet = replicaSet;
  process.env.FIBIO_JEST_MONGO_URI = replicaSet.getUri();
}
