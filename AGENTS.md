# AGENTS.md — astra-dsh-protocol-host

Astra Harness Protocol Host：一份持久的 `(protocol, externalId) → sessionId`
映射，加上六个控制面操作；线协议（ACP、A2A/ANP）是它前面的薄适配器。
边界与非目标见 `astra-harness` 仓的 `docs/design/protocol-host.md`。

## 硬规则

1. **零构建时依赖**：不 import harness 内部包；harness 表面在
   `src/plugin.ts` 里结构化声明，运行时由宿主进程提供。
2. **唯一映射**：`MappingStore` 是会话映射的唯一所有者；适配器不得自留副本。
3. **`selectModel` 三字段缺一即拒**：`provider` / `model` / `reasoningEffort`。
4. 线协议不在这里变；它们在适配器里变。
5. 未知 key：`cancel` / `closeSession` 无害跳过；`prompt` / `selectModel`
   抛 `UnknownSessionError`。这是契约，不是实现细节。

## 工作流

- 分支：`main`（发行线）+ `development`（开发线）；`feat/*` 合入
  `development`，`main` 只走 PR。
- 提交：conventional commits，GPG 签名（仓库级已钉 name/email/signingkey）。
- 验证：`pnpm test` 与 `pnpm build` 必须过再提交。
- 变更阶梯：L0 修 bug 直接修；L1 行为变更测试先行；L2 契约变化走
  文档 → 测试 → 代码，同批合入。判定线与纪律见 astra-harness 的
  `GOVERNANCE.md`。

## 文档

文档改动遵循 `astra-harness` 仓的 `docs/AGENTS.md` 同款标准：一段一行、
双语成对。
