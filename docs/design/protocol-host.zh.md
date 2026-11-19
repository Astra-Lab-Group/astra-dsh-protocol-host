# astra-dsh-protocol-host — 设计与契约

状态：首版。范围：host service 的公开契约、会话映射与适配器边界。harness 侧的设计
依据在 `astra-harness/docs/design/protocol-host.md`；本文档是适配器与服务代码实现的契约。

## 目的

一份持久化的 `(protocol, externalId) → sessionId` 映射，以及其后的统一控制面；
协议适配器保持薄。适配器负责翻译各自的线上协议，会话相关的一切归 host 所有——两个
适配器永远不会对"某个外部会话对应哪个 harness 会话"产生分歧。

## 契约（`ProtocolHostContract`）

| 操作 | 语义 | 未知 key |
|:--|:--|:--|
| `ensureSession(key, firstPrompt?, createOptions?)` | 返回映射的会话 id；不存在时创建并登记 | 创建 |
| `listSessions({ protocol, all? })` | 某协议的映射记录（`all` 供聚合界面列全部） | — |
| `prompt(key, request)` | 发送一条提示；在回合终态时 resolve | **抛出** |
| `cancel(key)` | 取消进行中的回合 | no-op |
| `closeSession(key)` | 关闭会话并删除映射 | no-op |
| `deleteSession(key)` | 删除会话的持久化产物并删除映射 | no-op |
| `selectModel(key, model)` | 选择模型；`provider`、`model`、`reasoningEffort` 三者必填 | **抛出** |
| `rewind(key, fromSeq)` | 把已映射会话回卷到包含式事件序号，并把 key 重新映射到产生的分支 | 未知 key 或非法序号时**抛出** |

`firstPrompt` 与 `createOptions` 只描述创建；映射已存在时二者被忽略——它们从不表示
恢复。`deleteSession` 是 session sweeper 与插件存储保留策略的基座。

## 映射

- 键：`ExternalSessionKey` = `{ protocol, externalId }`；协议 id 即适配器 id。
- 存储：单个持久 JSON 文件，写入采用原子替换（tmp + rename）；路径在启动时绑定。
- `MappingRecord` 携带会话 id、协议、外部 id，以及由 prompt/cancel/selectModel
  刷新的 ISO-8601 `updatedAt`。

## 适配器边界

适配器（`ProtocolAdapter`）把一种线上协议翻译成上述契约调用。它不得：

1. 导入 harness 内部包；
2. 维护第二份会话映射；
3. 缓存 agent 目录；
4. 在本仓库内修改线上协议（协议变更属于适配器包）。

## 后端

`SessionBackend` 是面向 harness 的一侧：`createSession`、`prompt`、`closeSession`、
`delete`、`selectModel`。host 负责参数与映射的校验；会话生命周期归后端。

## 失败语义

- `prompt` / `selectModel` 遇到未知 key **抛出**：调用方要求操作一个不存在的会话。
- 生命周期操作（`cancel`/`close`/`delete`）遇到未知 key 为 no-op：契约规定幂等。
- 映射文件损坏或不可读 **使挂载失败**；空映射与不可读映射绝不可混为一谈。

## 非目标（v1）

agent 目录、能力表、信任等级、投递队列、媒体、审批 UI。
