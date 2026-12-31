export default async function teardown() {
  await globalThis.fibioJestReplicaSet?.stop();
}
