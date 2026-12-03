p = 'src/main/api.ts'
s = open(p, encoding='utf8').read()
if 'KafkaSession' in s:
    raise SystemExit('already patched')


def rep(a, b):
    global s
    assert a in s, a
    s = s.replace(a, b, 1)


rep("import { ShellSession } from './drivers/shell';",
    "import { ShellSession } from './drivers/shell';\nimport { KafkaSession, ResetTarget, ResetPlan } from './drivers/kafka';")
rep("type Session = RedisSession | SqlSession | ShellSession;",
    "type Session = RedisSession | SqlSession | ShellSession | KafkaSession;")
rep(": s instanceof SqlSession ? s.version : 'SSH';",
    ": s instanceof SqlSession || s instanceof KafkaSession ? s.version : 'SSH';")
rep(": s instanceof SqlSession ? s.version : '';",
    ": s instanceof SqlSession || s instanceof KafkaSession ? s.version : '';")
rep("    if (c.type === 'ssh') return new ShellSession(this.store, c);",
    "    if (c.type === 'ssh') return new ShellSession(this.store, c);\n    if (c.type === 'kafka') return new KafkaSession(this.store, c);")

block = '''  // ---- kafka ----
  private kafkaGuard(s: KafkaSession, text: string, v: Verdict, confirmName?: string) {
    try {
      enforce(s.conn, v, confirmName);
    } catch (e) {
      this.store.addHistory({ connId: s.conn.id, kind: 'kafka', text, blocked: true });
      throw e;
    }
    this.store.addHistory({ connId: s.conn.id, kind: 'kafka', text });
  }
  kfBrokers(sid: string) {
    return this.session(sid, KafkaSession).brokers();
  }
  kfTopics(sid: string) {
    return this.session(sid, KafkaSession).topics();
  }
  kfTopic(sid: string, topic: string) {
    return this.session(sid, KafkaSession).topicDetail(topic);
  }
  kfTopicConfig(sid: string, topic: string) {
    return this.session(sid, KafkaSession).topicConfig(topic);
  }
  kfGroups(sid: string) {
    return this.session(sid, KafkaSession).groups();
  }
  kfGroup(sid: string, groupId: string) {
    return this.session(sid, KafkaSession).groupDetail(groupId);
  }
  kfBrowse(sid: string, topic: string, partition: number, opts: { from?: string; limit: number }) {
    return this.session(sid, KafkaSession).browse(topic, partition, opts);
  }
  kfResetPlan(sid: string, groupId: string, topic: string, target: ResetTarget) {
    return this.session(sid, KafkaSession).resetPlan(groupId, topic, target);
  }
  /** The plan is recomputed here; the renderer's copy is only used for the preview. */
  async kfResetApply(sid: string, groupId: string, topic: string, target: ResetTarget, confirmName?: string) {
    const s = this.session(sid, KafkaSession);
    this.kafkaGuard(s, `reset-offsets --group ${groupId} --topic ${topic} --to ${JSON.stringify(target)}`,
      { write: true, danger: true, reason: '重置消费组 Offset 会让消费者重复消费或跳过消息' }, confirmName);
    const plan: ResetPlan[] = await s.resetPlan(groupId, topic, target);
    await s.resetApply(groupId, topic, plan);
    return plan;
  }
  async kfProduce(sid: string, topic: string, msg: { key?: string; value: string; partition?: number; headers?: Record<string, string> }) {
    const s = this.session(sid, KafkaSession);
    this.kafkaGuard(s, `produce --topic ${topic}` + (msg.key ? ` --key ${msg.key}` : ''), { write: true, danger: false, reason: '发送消息' });
    return s.produce(topic, msg);
  }
  async kfCreateTopic(sid: string, name: string, partitions: number, replicas: number) {
    const s = this.session(sid, KafkaSession);
    this.kafkaGuard(s, `create --topic ${name} --partitions ${partitions} --replication-factor ${replicas}`, { write: true, danger: false, reason: '创建 Topic' });
    return s.createTopic(name, partitions, replicas);
  }
  async kfAddPartitions(sid: string, topic: string, count: number, confirmName?: string) {
    const s = this.session(sid, KafkaSession);
    // Partitions can't be removed again, and adding them changes key-to-partition mapping.
    this.kafkaGuard(s, `alter --topic ${topic} --partitions ${count}`, { write: true, danger: true, reason: '扩分区不可撤销，且会改变按 key 分区的映射' }, confirmName);
    return s.addPartitions(topic, count);
  }
  async kfDeleteTopic(sid: string, topic: string, confirmName?: string) {
    const s = this.session(sid, KafkaSession);
    this.kafkaGuard(s, `delete --topic ${topic}`, { write: true, danger: true, reason: '删除 Topic 会丢失全部消息' }, confirmName);
    return s.deleteTopic(topic);
  }

  // ---- sql ----'''
rep("  // ---- sql ----", block)
open(p, 'w', encoding='utf8').write(s)
print('ok')
