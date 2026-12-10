<div align="center">
  <img src="src/brand/icon.svg" width="96" alt="">
  <h1>屎山重构器</h1>
  <p>让天下没有难写的屎山。</p>
  <p>
    <a href="https://autumnsonsweet.github.io/Refuctor/"><b>在线使用</b></a> |
    <a href="https://autumnsonsweet.github.io/Refuctor/en/">英文版</a> |
    <a href="README.en.md">English</a>
  </p>
  <br>
  <img src="docs/zh-desktop.png" width="720" alt="左边是原来的代码，右边是改到祖传档的结果">
</div>

<br>

一个项目从立项到变成完美的屎山，以前要好几任程序员接手、维护很多年。

现在有了大模型，拉翔的速度杠杠的，一句提示词下去就是七八页，合并前也没人细看，不同模型的写法混在一起，一两年就够了。

既然人不读了，那就都别读了！

我为这一年一年，这么多人前赴后继堆屎山的重复劳动感到不平。我希望前人花几年堆出来的屎山，后人几秒钟就能得到。这是我的信念，也是我建立这个项目的原因。

## 四档

屎山重构器支持 JavaScript、TypeScript、Python 和 Go，分四档：

| 档位     | 改什么                                             |
| -------- | -------------------------------------------------- |
| 实习生   | 只动名字和注释。机器打分几乎不变，人已经看不懂了。 |
| 外包     | 再加层层嵌套、绕远的判断、没用的运算和复制粘贴。   |
| 祖传     | 再加万能函数、全局变量和一层套一层的包装。         |
| 屎山之巅 | 全部叠满，体积翻二十倍。                           |

种子相同，改出来的屎山也一模一样。

## 名字的来历

Refuctoring 这个词出自 2006 年愚人节的恶搞会议网站 Waterfall 2006，Jason Gorman 在上面挂了一场叫 [Refuctoring](https://waterfall2006.com/gorman.html) 的讲座。按他的定义，refuctoring 是通过一系列可逆的小改动，把设计良好的代码改得除了你自己谁都维护不了；完整的回归测试保证没人会发现。屎山重构器自带回归测试，还去掉了「除了你自己」。

## 本地运行

需要 Node 24。

```sh
npm ci
npm run dev                              # http://localhost:5179/Refuctor/
npm run cli -- ../my-project -l legacy   # 结果写到 ../my-project-refuctored
npm run cli -- --help                    # 命令行的全部选项
```

命令行核对时会在你的电脑上运行这些代码，来路不明的代码请加 `--no-calls`。

`npm run check` 跑代码检查，`npm run typecheck` 跑类型检查，`npm test` 跑单元测试，本机没有 Python 或 Go 时相关测试会跳过。`npm run test:e2e` 跑浏览器测试，第一次运行前先执行 `npx playwright install`。

## 许可证

代码以 [MIT 许可证](LICENSE)发布。评分部分改自 fuck-u-code（MIT）。Babel、Pyodide、tree-sitter 等第三方组件的许可证见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
