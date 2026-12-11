---
description: "Astra Harness Protocol Host：一份持久的 `(protocol, externalId) → sessionId` 映射，加上薄协议适配器（ACP、带 ANP 的 A2A）背后的六操作控制面。设计与边界：..."
kind: "package-reference"
---

# astra-dsh-protocol-host

[English](README.md) | 中文

## 概述

Astra Harness Protocol Host：一份持久的 `(protocol, externalId) → sessionId` 映射，加上薄协议适配器（ACP、带 ANP 的 A2A）背后的六操作控制面。设计与边界：`astra-harness/docs/design/protocol-host.md`。

非目标（v1）：智能体目录、能力表、信任等级、投递队列、媒体、审批 UI。适配器绝不导入 harness 内部包、绝不维护第二份会话映射、绝不缓存智能体目录。

## 目录

- 布局
- 验证
- 硬规则

## 布局

- `src/types.ts` —— 适配器与后端契约
- `src/mapping-store.ts` —— 持久 JSON 映射，写时原子替换
- `src/host.ts` —— 宿主服务及其校验规则
- `src/plugin.ts` —— cordis 插件入口；在自己的上下文中一次性绑定会话后端

## 验证

```sh
pnpm install
pnpm test
pnpm build
```

## 硬规则

1. 不从 harness 内部包导入任何东西。
2. 映射只有一份、归属这里；适配器不得复制它。
3. `selectModel` 要求 `provider`、`model`、`reasoningEffort` 三者同时给出。
4. 线上协议永不在此改变；它们在适配器里改变。

## 开发备注

用本仓库的标准工作流构建与测试（`npm run build`、`npm test`）；循环流程见 AGENTS.md。

## 模型体验

间接地，经由它为协议适配器创建并路由的会话。

#### KV Cache 效应

新建会话开一个全新前缀；被路由的 prompt 追加到已有会话，与本地轮次完全一样。


## 已知限制与延后工作

- **v1 非目标不变** — 智能体目录、能力表、信任等级、投递队列、媒体与审批 UI 仍在范围之外。
- **映射只有一份、归属这里** — 自行维护会话簿记的适配器不能使用本宿主；映射必须有唯一属主。
