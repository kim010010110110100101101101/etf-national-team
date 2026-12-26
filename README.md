# 国家队宽基ETF · 汇金系持仓基准观察

GitHub 仓库：<https://github.com/kim010010110110100101101101/etf-national-team>

在线页面：<https://kim010010110110100101101101.github.io/etf-national-team/>

一个**纯静态、可直接部署 GitHub Pages** 的本地 Node 项目：用公开的日度份额、收盘价和定期报告，浏览 22 只宽基 ETF 的汇金系 H0 固定基准、日/周/月/季分期、季报校准与 20% 上界约束。

不需要服务器、不需要 SQLite、没有前端依赖。数据是 `docs/data/*.json`，页面是原生 JS + Canvas。

![dashboard preview](docs/preview.png)

> **只想看页面？** 直接双击项目根目录的 **[国家队宽基ETF_展示页.html](国家队宽基ETF_展示页.html)**，或运行 `npm run preview` 后打开 <http://127.0.0.1:4173/>。单文件页把 22 只 ETF 的全部序列、样式和脚本都内嵌在一个 HTML 里，`file://` 也能完整交互，不需要起服务。

## 快速看

- 主图默认 **上市份额**（交易所每日披露，不含场外）；可在「图表指标」切换到 **H0固定基准市值**：2025年报披露的汇金系 H0 × 当日收盘价，只随价格变动，**不是实际持仓**。
- 周期：**默认是月频（最近3年，36个月）**；也可切换 **日** 最近3个月（60个交易日）、**周** 最近1年（52周）、**季** 最近3年（12个季度，最后一个为2026Q4进行中）。
- **图表可切换折线图 / 柱状图**（主图和单只 ETF 弹窗都支持）；柱状图纵轴从 0 起，切换状态写入链接的 `chart=line|bar` 参数。
- 图表悬停时显示对齐当前期的竖向参考线和顶部日期标签，并同步显示该期**当前所选指标**的数据提示（只显示一项：上市份额或 H0 基准市值）；鼠标移出后清除。
- 每只 ETF 可点开看单只的分期序列和季报校准。
- 季报发布后：季末总份额采用「期末基金份额总额」，与交易所「上市份额」的差额单独记录；2026Q4 显示为「待季报」。
- 20% 约束面板：用 NIFD 的 14 只样本演示为何「全流量归属汇金」在 Q1 不成立；它不是点估计。

## 本地运行

要求 Node.js >= 20（本次构建用 Node 22.12.0 验证）。项目没有第三方依赖。

```bash
npm run build          # 生成 docs/data 和 单文件展示页
npm run preview        # http://127.0.0.1:4173/
npm test
npm run check:browser  # 可选；需要 Google Chrome + 已运行的 preview 服务
```

`docs/index.html` 通过 fetch 读取拆分后的 JSON，所以不要直接双击它（浏览器在 file:// 下不允许 fetch）。想直接双击查看，请用根目录的 **`国家队宽基ETF_展示页.html`**（单文件内嵌数据）；`npm run build` 会自动重新生成它。用 `npm run preview` 或 GitHub Pages 则是完整的多文件版本。

## 部署到 GitHub Pages

推荐 **GitHub Actions**：

```bash
git init -b main
git add .
git commit -m 'init: 国家队宽基ETF 持仓基准'
git remote add origin git@github.com:<your-name>/<repo>.git
git push -u origin main
```

然后到仓库 **Settings → Pages → Build and deployment → Source**，选择 **GitHub Actions**。仓库里的 `.github/workflows/pages.yml` 会在 push、手动触发和每天 09:13 UTC（北京时间 17:13）升级数据并部署。

如果不想用 Actions：把 **Source** 设成 **Deploy from a branch**，选 `main` 分支的 `/docs` 目录也能直接托管；两者任选其一。

> `pages.yml` 的 scheduler 会 `npm run refresh`，把新日线和已公布的季报更新进 `data/source/` 和 `docs/data/`，再提交并部署。若仓库默认分支不是 `main`，请顺手修改 workflow 的 `branches`。

## 更新数据 / 季报校准

```bash
npm run refresh
npm test && npm run build
```

`scripts/refresh.mjs` 会：

1. 从 [H-Jett/etf-radar](https://github.com/H-Jett/etf-radar) 拉取 22 只 ETF 的日度份额与价格。H-Jett 的深市份额最近滞后（H-Jett 当时只到 12-16，而沪市已到 12-24），会从深交所 `fund_jjgm` 官方逐日接口补齐深市份额；H-Jett 尚未收录的沪市份额/全市场收盘价，再分别从上交所 ETF 规模接口和东方财富日K补齐。只有 22 只共同的交易日才进入合计。
2. 从天天基金 `FundArchivesDatas.aspx?type=gmbd` 拉取 22 只基金的季度「期末总份额 / 期末净资产」。
3. 重写 `data/source/daily.json` 和 `data/source/reports.json`，然后自动调用 `scripts/build.mjs`。

**季报校准逻辑**（`scripts/build.mjs`）：

- 报告日若落在周末，使用不晚于报告日的最后一个共同交易日对齐（例如 2024-03-31 → 2024-03-29）。
- 季报报告的 **基金总份额**（含场外） − 同日 **上市份额** = 校准差；差异率和差异主要来源（部分基金）写入页面。
- 季末的官方总份额、20% 上限的 S 都用季报基金总份额，不用日度上市份额。
- 最新日线尚早于报告日 7 天以上时，会先跳过该报告；`reports.json` 中还没有报告日数据时，季度保持「待披露」。2026Q4 目前就是待披露，不会被错误挂到最新日线。
- 季报公布后重新 `npm run refresh` / `npm run build`，该季度会变成「已校准」。

**H0 不再自动更新**：2025 年报是最后一份披露「上市基金前十名持有人」的年度报告（证监会 2026 年定期报告新规自 2026-05-01 起取消该项），因此 2025-12-31 的汇金系 H0 是本页的终点快照。若未来出现新的 H0 披露，手动更新 `data/source/etfs.json` 的 `h0` / `h0_ratio` / `n_accounts`、`data/source/h0_snapshots.json` 和 `meta.h0_as_of`。

## 口径与修正

- **H0**：2025 年报「上市基金前十名持有人」中的汇金系账户（汇金投资、汇金资管及汇金资管专户）合计。22 只宽基合计 **3,747.89 亿份**，约占 2025 年末上市总份额的 **74.0%**。22 只宽基的 H-Jett 国家队持有人全部属于汇金系，未发现社保/证金/养老金进入前十。
- **H0固定基准市值** = Σ H0ᵢ × 当日收盘价ᵢ；**不交易、只随价格**，不是实际持仓。
- **日度份额**：H-Jett/etf-radar 的交易所上市份额（不含场外）；H-Jett 深市份额滞后时用深交所官方逐日接口补齐，最新交易日为 2026-12-25。区间 2024-01-02 至 2026-12-25，共 724 个共同交易日；2023-12-29 为计算首周期变化的期初基准。
- **季报校准**：季度报告的「期末基金份额总额」是**基金总份额（含场外份额）**。上一版回溯把 510310 的日度-季报差归因为「数据源误差」并不准确：2025 年末 510310 基金总份额 659.34 亿份、场外约 0.81 亿份、上市份额 658.54 亿份，而日度序列正好是 658.54。差额是**口径差**，不是错数。
- **20% 上限**：Σ min(H0ᵢ, nᵢ×20%×S_季报ᵢ)，nᵢ 为 2025 年报前十大中可见的汇金账户数。159629 在 2026Q1/H1/Q3 有匿名机构≥20%披露，不能套「无披露→每户<20%」的前提，已从 13 只上限中剔除；13 只的账户法上限为 818.67 / 341.02 / 439.43 亿份（Q1–Q3）。若前十大以外还有账户，上界更高。
- **20% 约束的具体数字**（2026）：Q1 14 只季报总份额 1,891.76 亿份、账户法上限 821.46 亿份、全流量归属汇金 1,164.76 亿份（**超限，不能用**）；Q2 342.45 / 77.10；Q3 442.99 / 317.76。
- **2026 年为什么只有区间**：新规取消前十大持有人姓名；仅当单一投资者≥20%时仍需披露。2026 年的真实持仓没有公开点名数据，任何点估计只能是机构推测。

## 数据与脚本

```
data/source/
  etfs.json           22只宽基ETF：H0、H0占比、账户数、名称
  daily.json          2023-12-29 基期 + 2024-01-02~2026-12-25 日度份额/收盘价（22×724）
  reports.json        2024Q1~2026Q3 季报期末基金总份额/净资产（22只）
  h0_snapshots.json   2024-06-30~2025-12-31 四次 H0 实际披露快照
  constraints.json    14只约束样本的逐季 20% 上限、全流量/固定比例法、披露审计
  meta.json           最新日线日期、上游生成时间
docs/
  index.html          唯一页面入口
  assets/style.css
  assets/app.js       原生 JS：周期切换 / Canvas 图表 / 弹窗 / 校准
  data/index.json     前端总数据（约34KB）
  data/etf/*.json     22只ETF的日/周/月/季序列（按需加载）
scripts/
  build.mjs           从 data/source 生成 docs/data（聚合、窗口、校准、约束）
  refresh.mjs         从上游刷新日线 + 季报，然后 build
  serve.mjs           仅本地预览用的静态文件服务器
  check-browser.mjs   可选的 Chrome headless 交互冒烟测试
tests/data.test.mjs   数据完整性测试（node:test，无第三方依赖）
```

## 默认展示窗口

| 周期 | 展示窗口 | 当前期数 |
|---|---|---:|
| 日 | 最近3个月 | 60个交易日 |
| 周 | 最近1年 | 52周 |
| 月 | 最近3年 | 36个月 |
| 季 | 最近3年 | 12个季度 |

数据量很小：`data/source` 约 300KB，`docs/data` 约 480KB。

## 数据源与边界

- [H-Jett/etf-radar](https://github.com/H-Jett/etf-radar)：日度份额、价格、2025年报 H0 快照。
- [深交所基金规模 fund_jjgm](https://fund.szse.cn/) / [上交所 ETF 规模](https://www.sse.com.cn/)：补齐 H-Jett 滞后的深市份额及 12-25 沪市份额。
- [东方财富日K](https://quote.eastmoney.com/)：补齐 H-Jett 尚未收录的最新交易日收盘价。
- [天天基金 规模变动](https://fundf10.eastmoney.com/gmbd_510300.html)：季报期末总份额。
- [NIFD 2026年上半年股票市场分析报告](http://www.nifd.cn/Uploads/SeriesReport/4836a94b-35cf-4a74-9119-1d0ad7ca2909.pdf)：14只约束样本和 20% 上限法。
- 2025年报 / 2026Q1-H1-Q3 定期报告原文：前十大持有人、单一投资者≥20%披露。

数据来源权利归原出处；本项目只做公开数据的整理和展示，**不构成投资建议**。本页能够验证的是总份额、H0固定基准、季报校准和 20% 约束，不能单凭这些数据推出「汇金今天实际持有多少」。

## License

本项目代码采用 [MIT License](LICENSE) 开源。`data/source/` 与页面中的统计数据来自上述公开来源，数据本身的权利归原出处。
