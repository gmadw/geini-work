# Changelog

本项目遵循 [Semantic Versioning](https://semver.org/lang/zh-CN/)（`MAJOR.MINOR.PATCH`）和 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/) 的写法。
版本号的唯一事实来源是 `package.json` 的 `version` 字段，其余位置都从它派生。

## [Unreleased]

## [3.0.0] - 2026-12-25

- 版本号更新到 3.0.0

## [2.0.0] - 2026-12-24

- 版本号更新到 2.0.0

## [1.0.0] - 2026-12-21

- 版本号更新到 1.0.0

## [0.1.0] - 2026-12-21

### Added
- 初始版本基线：工具调用循环、权限审批、会话恢复与分叉、长期记忆、技能/MCP/插件扩展、助理模式、浏览器工作台、定时任务与决策账本。
- 版本号管理：`geini --version`、`geini version [show|check|bump]`、`scripts/version.mjs`，以及以 `package.json` 为单一事实来源的 CHANGELOG 与发布标签流程。
