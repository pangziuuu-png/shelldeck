declare module 'node-zookeeper-client' {
  const zk: {
    createClient(connStr: string, opts?: { sessionTimeout?: number; spinDelay?: number; retries?: number }): any;
    CreateMode: { PERSISTENT: number; EPHEMERAL: number; PERSISTENT_SEQUENTIAL: number; EPHEMERAL_SEQUENTIAL: number };
  };
  export default zk;
}
