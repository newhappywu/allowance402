# x402 第三方互操作支持矩阵（清单 08 调研）

> 调研日期：2026-12-25。范围：只做桌面调研，未注册账号、未安装任何包、未做链上交易。
> 结论先行：**共同支持存在，但 Allowance402 现有模式与之不兼容。** 官方 x402 现行版本 v2 已有 Stellar 的 `exact` 方案（`stellar:testnet` / `stellar:pubnet`，SEP-41 代币，Soroban 授权条目签名，facilitator 垫付手续费），且有官方 SDK、托管 facilitator 与可本地运行的独立商户/客户端示例。Allowance402 的 `x402-stellar/1`（经典 XLM 支付 + 交易哈希作凭证 + memo 绑定）与官方线格式在版本字段、头部、凭证类型、资产类型四处都不一致，**不能宣称兼容**；互操作需要新增一个并行的官方 v2 适配层（见 §6 工作量估算），而不是改几个字段。

## 1. 协议现状（已验证事实）

| 维度 | 现状 | 来源 |
|---|---|---|
| 治理 | x402 由 Coinbase 创建，现由 Linux Foundation 下的 x402 Foundation 维护；规范仓库已从 `coinbase/x402` 迁至 `x402-foundation/x402`（旧仓库链接仍可达） | [S1][S2] |
| 协议版本 | 现行 **v2**（`x402Version: 2`，数字型；规范定版 2025-12-09）；v1 为旧版，SDK 保留向后兼容回退 | [S3][S4] |
| HTTP 传输（v2） | 402 响应头 `PAYMENT-REQUIRED`（base64 JSON `PaymentRequired`，含 `x402Version`/`resource`/`accepts`）；客户端重试头 `PAYMENT-SIGNATURE`（base64 `PaymentPayload`，含 `accepted` + scheme 专属 `payload`）；结算回执头 `PAYMENT-RESPONSE`。v1 对应为 402 响应体 JSON + `X-PAYMENT` / `X-PAYMENT-RESPONSE` 头 | [S3][S5] |
| 网络标识 | CAIP-2：EVM `eip155:<chainId>`、Solana `solana:<genesisHash>`、**Stellar `stellar:pubnet` / `stellar:testnet`**，另有 TON、Algorand、Aptos、Hedera、NEAR、XRPL、Cardano、Casper 等 | [S6] |
| 支付方案 | `exact`（固定价，全网络）、`upto`（用量计费，EVM/Solana）、`batch-settlement`（EVM/Solana）。Stellar 只有 `exact` | [S7][S8] |
| `exact` 实现网络 | EVM、SVM(Solana)、AVM(Algorand)、**Stellar**、Aptos、Casper、Hedera、TON、Canton、Cardano、Keeta、Concordium、NEAR、XRPL；Sui/TRON/Starknet 等为 spec-only（有规范无参考实现） | [S7][S6] |
| SDK 语言覆盖 | Stellar `exact` 仅 TypeScript SDK 实现；Go/Python SDK 不支持 Stellar | [S8] |

## 2. Stellar 上的官方 x402（已验证事实）

| 维度 | 现状 | 来源 |
|---|---|---|
| 方案规范 | `specs/schemes/exact/scheme_exact_stellar.md`：客户端构建调用 SEP-41 代币 `transfer(from, to, amount)` 的 Soroban 合约调用交易，**只签授权条目（auth entry）不签整笔交易**，payload 为 `{"transaction": "<base64 XDR>"}`；facilitator 垫付手续费（`extra.areFeesSponsored: true`）、模拟、验证后提交。`x402Version` 必须为 2 | [S9] |
| 资产范围 | **仅 SEP-41 Soroban 代币，经典 Stellar 资产不支持**（规范明文）。默认资产 USDC（7 位小数）；testnet USDC 的 SEP-41/SAC 合约 `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA`，mainnet `CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75`。收款方/付款方经典账户需有对应 trustline | [S9][S1][S10] |
| 金额语义 | `accepts[].amount` 为代币最小单位整数字符串，`exact` 要求严格相等（不多付不少付）；授权过期以 ledger 计（`maxTimeoutSeconds` 换算，默认约 60 秒 ≈ 12 ledger） | [S9][S11] |
| 官方包 | `@x402/stellar`（Apache-2.0）提供 client/server/facilitator 三侧 `ExactStellarScheme` 与 `createEd25519Signer`（SEP-43 `SignAuthEntry`/`SignTransaction`）；配套 `@x402/core`、`@x402/express`（商户中间件）、`@x402/fetch`（客户端自动付费）。要求 Node ≥ 22 | [S12][S13] |
| 包版本 | 多个 2026-12 的第三方项目锁定 `@x402/*` **2.34.0**（其依赖 `@stellar/stellar-sdk@^17.4.0`）；另有二手来源称 2.35.0 已发布（2026-12-22 核查）。npm 页面本次抓取被拒（403），**最新版本号未直接核实**，接入时应以 npm 当日版本为准并精确锁定（上游迭代很快，2.x 小版本频繁） | [S14][S15] |
| 托管 facilitator | ① x402.org 默认 facilitator：含 `stellar:testnet`，免配置、仅测试网。② Coinbase CDP facilitator：Stellar 仅 testnet（其主网覆盖为 EVM/Solana）。③ **Built on Stellar（OpenZeppelin Relayer + x402 Facilitator Plugin）**：testnet + mainnet、免费、垫付手续费、标准 `/verify` `/settle` `/supported`，但需 API key（testnet key 免认证生成，mainnet 需 GitHub OAuth） | [S6][S16][S17] |
| 社区 facilitator | Vellar、Rail402、AlgoVoi 等（Stellar 文档列为社区项目，未经 SDF 维护、成熟度不一；Rail402 另有自研 `upto` 方案，非官方规范） | [S1][S18] |
| 可本地运行的独立实现 | ① `stellar/x402-stellar`（SDF 官方示例仓库）：facilitator 示例 + simple-paywall（Express 商户 + React 客户端），pnpm 三终端或 Docker Compose 本地跑。② `OpenZeppelin/relayer-plugin-x402-facilitator` 可自托管。③ 第三方一致性实现 `accensa/x402-facilitator-stellar` 自述通过上游 e2e 10/10 场景（2026-08-26，非生产、未部署）。④ Python 包 `x402-stellar`（0.1 早期版、仅 testnet、未审计） | [S19][S17][S20][S21] |
| 演示端点 | Stellar 官方 demo `https://stellar.org/x402-demo/api/protected/testnet`（0.01 testnet USDC），文档称已用 `@x402/stellar` + `@x402/fetch` 实测 | [S13] |

## 3. Allowance402 现有模式（本仓库事实）

来源：`src/x402.js` 头注释与实现、`package.json`。

- 版本字符串 `x402-stellar/1`（自有命名，非官方数字版本），网络标识 `stellar-testnet`（非 CAIP-2）。
- 402 响应体 JSON 内嵌 `accepts` 列表（v1 风格位置），无 `PAYMENT-REQUIRED` 头。
- 凭证为 `X-PAYMENT` 头 base64 JSON `{x402Version, scheme, network, payload:{txHash, memo}}`——**已结算交易的哈希证明**，商户事后去 Horizon 核对金额/收款方/资产/memo；另支持旧头 `x-payment-tx`。
- 资产为经典 XLM（及经典资产描述 `{code, issuer, decimals}`），金额为 stroops 整数，靠 memo（≤28 字节）把链上支付绑到报价；允许付 ≥ 报价金额（`verifySettlement` 语义为至少付够）。
- 无 facilitator 角色：付款方自己提交交易并付手续费，商户自己验证。
- 依赖 `@stellar/stellar-sdk@^13.0.0`，Node ≥ 22.5。

## 4. 差异对照（为什么现在不兼容）

| 维度 | 官方 x402 v2（Stellar exact） | Allowance402 `x402-stellar/1` | 兼容？ |
|---|---|---|---|
| 版本字段 | `x402Version: 2`（数字） | `"x402-stellar/1"`（字符串） | ✗ |
| 挑战载体 | `PAYMENT-REQUIRED` 头 | 402 响应体 `accepts` | ✗（近似 v1，但字段亦不同） |
| 凭证头 | `PAYMENT-SIGNATURE` | `X-PAYMENT`（v1 头名） | ✗ |
| 凭证内容 | 未结算的授权：签过 auth entry 的 Soroban 调用 XDR，facilitator/商户提交结算 | 已结算证明：交易哈希，商户事后核对 | ✗（语义相反：授权 vs 回执） |
| 网络标识 | `stellar:testnet`（CAIP-2） | `stellar-testnet` | ✗ |
| 资产 | SEP-41 合约代币（`asset` 为 `C…` 合约地址），经典资产明文不支持 | 经典 XLM / 经典资产 `{code, issuer}` | ✗ |
| 金额 | 最小单位字符串、严格相等 | stroops 整数、≥ 报价即可 | ✗ |
| 绑定方式 | auth entry 本身绑定 from/to/amount/过期 ledger，无 memo | memo 绑定报价 | ✗ |
| 手续费 | facilitator 垫付，付款方只需代币 | 付款方自付 XLM 手续费 | ✗ |
| 结算方 | facilitator（或商户自 facilitator）验证+提交 | 付款方提交，商户查 Horizon | ✗ |

共同点只有概念层：HTTP 402 + `accepts` 列表 + `scheme: "exact"` 这个名字 + base64 JSON 凭证头。任何官方客户端（`@x402/fetch` + `@x402/stellar`）都无法支付 Allowance402 当前的 402 响应，Allowance402 客户端也无法支付官方商户。

## 5. 共同支持是否存在

**存在，且是官方一等支持**（不是社区 hack）：协议 v2 + `exact` + `stellar:testnet`/`stellar:pubnet` + SEP-41 代币，有官方 TypeScript SDK、x402.org/Coinbase testnet facilitator、OpenZeppelin 托管 facilitator（双网）、SDF 示例仓库。选定互操作目标应为：

> **x402 v2 / `exact` / `stellar:testnet`（先行）/ SEP-41 USDC（testnet SAC `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA`）/ facilitator 用 x402.org 默认（免 key）或自托管 `stellar/x402-stellar` 示例 facilitator / 客户端 `@x402/fetch`+`@x402/stellar`、商户 `@x402/express`+`@x402/stellar`（版本精确锁定，调研时 2.34.0 为多方实测版）。**

注意资产层面的取舍：官方方案付的是 SEP-41 代币而非经典 XLM。理论上原生 XLM 的 SAC 合约也实现 SEP-41 接口（MPP 文档明确 XLM 经 SAC 可作 SEP-41 代币 [S22]），但 x402 侧默认资产与 facilitator 策略围绕 USDC 等锚定资产（有二手来源称 `@x402/stellar` ≥2.23 对 facilitator 默认只认锚定资产并设单笔 $1 上限 [S23]）；**XLM-SAC 能否通过公共 facilitator 未验证**，不应作为互操作路径的前提。走 USDC testnet 是已验证路径，但这意味着 Allowance402 的限额/审批账本要新增一种计价资产（或做 XLM↔USDC 换算层）。

## 6. 若要互操作：适配器工作量（估算，属推测）

原则：**并行新增官方 v2 通道，保留现有 `x402-stellar/1` 通道**，不做破坏性改名。商户侧与客户端侧可分开做：

**A. 商户侧（让官方客户端能付 Allowance402 的付费 API）——中**
1. 引入 `@x402/core` + `@x402/stellar`（精确锁版）及 Soroban RPC 配置；注意其 `@stellar/stellar-sdk@^17` 与本仓库 `^13` 的版本冲突，需升级本仓库 SDK 或隔离依赖（已有第三方报告双份 stellar-sdk 导致验证失败 [S14]）——这是最大不确定项。
2. 402 响应增加 `PAYMENT-REQUIRED` 头（v2 `PaymentRequired`：`accepts[].asset` = USDC SAC 合约、`amount` 最小单位字符串、`payTo`、`maxTimeoutSeconds`、`extra.areFeesSponsored`），或直接挂 `@x402/express` 中间件（本仓库是自有 server，需适配）。
3. 结算走 facilitator `/verify`+`/settle`（x402.org testnet 免 key 先行；或自托管示例 facilitator 免注册），成功后回 `PAYMENT-RESPONSE` 头；把结算结果（tx hash、金额、付款方）写入现有 ledger/审计。
4. 收款账户建 USDC trustline；定价从 XLM stroops 映射到 USDC 最小单位。
5. 互操作验收：用未修改的官方客户端（`@x402/fetch` + `createEd25519Signer`）或 SDF simple-paywall 客户端付一笔 testnet USDC 并核对链上结算。

**B. 客户端侧（让 Allowance402 的 agent 能付官方商户）——中**
1. 付款前解析 `PAYMENT-REQUIRED`，把 `accepts` 条目映射进现有 policy 检查（限额/审批以 USDC 计价，需新增资产维度或汇率）。
2. 用 `ExactStellarScheme` 客户端 + `createEd25519Signer` 签 auth entry，`PAYMENT-SIGNATURE` 重试；付款账户需持有 testnet USDC（trustline + 兑换/水龙头来源，testnet 可用 DEX 换）。
3. 审批流时序变化：现有模式是"先付后出示哈希"，官方是"签授权→商户结算"，审批必须发生在**签名之前**，且授权约 60 秒过期，人工审批队列需考虑超时重签。

**C. 不做的事**：不把现有通道改名冒充官方；不接 mainnet/真钱；不注册需 OAuth 的 mainnet facilitator key。

粗估（推测）：A 或 B 单侧约 1–3 个工作日量级（含 SDK 版本冲突处理与 testnet 联调），双侧约一周内；主要风险不在协议代码（官方 SDK 现成），而在 SDK 大版本升级对现有 `src/chain.js` 的回归、以及 USDC 计价对 policy/ledger 的侵入面。

## 7. 阻塞点与风险

1. **资产不匹配（硬阻塞，需产品决策）**：官方 Stellar exact 不支持经典 XLM 支付；互操作 = 引入 SEP-41 USDC 计价与余额。XLM-SAC 路径未验证（见 §5）。
2. **SDK 版本冲突**：`@x402/stellar@2.34` 依赖 stellar-sdk ^17，本仓库 ^13；双份 SDK 已有第三方故障报告。升级需全量回归现有 testnet 支付路径。
3. **上游迭代快**：`@x402/*` 2.x 小版本频繁且有过 API 重构（2.12 时 Stellar 文档示例曾失效 [S12]）；必须精确锁版并以锁版当日文档为准。
4. **facilitator 依赖**：公共 facilitator 中 x402.org 仅 testnet；Coinbase Stellar 仅 testnet；双网的 Built on Stellar 需 API key（testnet 免认证生成、mainnet 需 GitHub OAuth——涉及账号注册，需 yin 决定）。自托管可避开注册，但要自担手续费账户与运维。
5. **授权时效**：auth entry 约 60 秒过期，与人工审批队列天然冲突，客户端侧需"审批通过后再签"或超时重签设计。
6. **已知上游缺陷**（二手来源）：muxed `M…` payTo 在 ≤2.34 facilitator 验证失败（用普通 `G…` 即可绕开）；合约账户（C…）付款方在 facilitator 侧仍有未修问题——Allowance402 用经典 G 账户，不受影响 [S15]。
7. **Go/Python 无 Stellar 实现**：若未来要非 TS 客户端，需自研或用社区 Python 包（早期未审计）。

## 8. 事实与推测的区分

- **已验证事实**：§1、§2 表中内容均出自官方文档/规范/示例仓库（docs.x402.org、developers.stellar.org、规范仓库、SDF 示例仓库），§3 出自本仓库代码。页面更新时间多在 2026-12-10 至 2026-12-18 之间，抓取于 2026-12-25。
- **二手/未直接核实**：`@x402/stellar` 最新版本号（2.34.0 多方锁定、2.35.0 单一二手来源；npm 直查被 403 拒绝）；facilitator 默认资产策略与 $1 上限 [S23]；accensa 一致性自述 [S20]；上游缺陷细节 [S15]。
- **推测**：§6 工作量估算、XLM-SAC 经公共 facilitator 的可行性、SDK 升级回归面大小。均需实际联调才能证实，本报告未做任何安装或链上验证。

## 来源

- [S1] x402 on Stellar — Stellar Developer Docs: https://developers.stellar.org/docs/build/agentic-payments/x402
- [S2] x402 on Stellar（Stellar 博客）: https://stellar.org/blog/foundation-news/x402-on-stellar
- [S3] x402 v2 HTTP 传输规范: https://github.com/coinbase/x402/blob/main/specs/transports-v2/http.md
- [S4] x402 V1→V2 迁移（二手梳理）: https://settlens.com/learn/x402-v1-to-v2-migration
- [S5] PAYMENT-REQUIRED 与 v2 头部（二手梳理）: https://settlens.com/learn/x402-v2-headers
- [S6] Networks & Token Support — x402 文档: https://docs.x402.org/core-concepts/network-and-token-support
- [S7] Exact scheme — x402 文档: https://docs.x402.org/schemes/exact
- [S8] SDK Features — x402 文档: https://docs.x402.org/sdk-features
- [S9] exact on Stellar 规范: https://github.com/coinbase/x402/blob/HEAD/specs/schemes/exact/scheme_exact_stellar.md
- [S10] Facilitators — x402 文档: https://docs.x402.org/dev-tools/facilitators
- [S11] FAQ — x402 文档: https://docs.x402.org/faq
- [S12] stellar-dev-skill issue #25（@x402/* v2.12 API 变更）: https://github.com/stellar/stellar-dev-skill/issues/25
- [S13] Pay for APIs with x402 — Stellar Agent Cookbook: https://developers.stellar.org/docs/tools/cli/agent-cli/guides/pay-for-apis-x402
- [S14] @x402/stellar 2.34 与双份 stellar-sdk 问题: https://github.com/winsznx/routedock/issues/808
- [S15] @x402/stellar 已知问题汇编（二手）: https://botpatch.ai/p/430/x402-stellar-smart-account-payer-rejected
- [S16] CDP Facilitator — Coinbase 文档: https://docs.cdp.coinbase.com/x402/seller/facilitator
- [S17] Built on Stellar x402 Facilitator — Stellar 文档: https://developers.stellar.org/docs/build/agentic-payments/x402/built-on-stellar
- [S18] Rail402（二手/社区）: https://glama.ai/mcp/servers/tolgayayci/rail402
- [S19] stellar/x402-stellar 示例仓库: https://github.com/stellar/x402-stellar
- [S20] accensa/x402-facilitator-stellar（社区一致性实现）: https://github.com/accensa/x402-facilitator-stellar
- [S21] x402-stellar（Python，PyPI）: https://pypi.org/project/x402-stellar/
- [S22] Stellar SEP-41 token payments — MPP 文档: https://mpp.dev/payment-methods/stellar
- [S23] x402 exact on Stellar 分析（二手）: https://www.llm4agents.com/blog/x402-exact-stellar-verify-settle-window-audit
