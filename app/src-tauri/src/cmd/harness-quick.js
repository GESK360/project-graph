(() => {
  if (window !== window.top || location.hostname !== "127.0.0.1") return;
  const key = "__FLUX_QUICK_KEY__";
  const editorSelector = '[data-composer-input][contenteditable="true"]';
  function sessionOf(editor) {
    if (!editor) return;
    const owner = editor.closest("[data-composer-session], [data-conversation-session]");
    const id = owner?.getAttribute("data-composer-session") || owner?.getAttribute("data-conversation-session");
    if (id) return id;
    const visible = Array.from(document.querySelectorAll("[data-conversation-session]")).filter(
      (el) => el.getClientRects().length,
    );
    if (visible.length === 1) return visible[0].getAttribute("data-conversation-session");
  }
  let displayed;
  let measuring;
  let settled;
  function observeReply(editor, sessionId) {
    if (!measuring) return;
    if (sessionId !== measuring.id) {
      clearTimeout(settled);
      settled = undefined;
      measuring = undefined;
      return;
    }
    const buttons = Array.from(document.querySelectorAll("button[aria-label],button[title]"));
    const has = (pattern) =>
      buttons.some(
        (button) => pattern.test(button.getAttribute("aria-label") || button.title) && button.getClientRects().length,
      );
    if (has(/^(停止|停止生成|停止响应|Stop|Stop generating|Stop response)$/i)) {
      measuring.busy = true;
      clearTimeout(settled);
      settled = undefined;
    } else if (measuring.busy && !settled && has(/^(发送|发送消息|Send|Send message)$/i)) {
      const sample = measuring;
      const elapsed = Math.round(performance.now() - sample.start);
      settled = setTimeout(() => {
        settled = undefined;
        if (measuring !== sample || !editor.isConnected || sessionOf(editor) !== sessionId) return;
        measuring = undefined;
        location.assign(
          "/__flux_graph__/settled?" + new URLSearchParams({ key, sessionId, elapsed, sample: sample.token }),
        );
      }, 350);
    }
  }
  function showSession() {
    const editor = Array.from(document.querySelectorAll(editorSelector)).find((el) => el.getClientRects().length);
    const sessionId = sessionOf(editor) || "";
    if (editor) observeReply(editor, sessionId);
    if (displayed === sessionId) return;
    displayed = sessionId;
    location.assign("/__flux_graph__/conversation?" + new URLSearchParams({ key, sessionId }));
  }
  window.addEventListener("DOMContentLoaded", () => {
    let frame;
    const observer = new MutationObserver(() => {
      if (!frame)
        frame = requestAnimationFrame(() => {
          frame = undefined;
          showSession();
        });
    });
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["data-composer-session", "data-conversation-session", "hidden", "aria-label", "title"],
    });
    showSession();
  });
  const digits = { 一: 1, 两: 2, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };
  const colors = { 红: "#ff0000", 蓝: "#0000ff", 绿: "#00ff00", 黄: "#ffff00", 黑: "#000000", 白: "#ffffff" };
  const toggles = { 网格: "showGrid", 背景网格: "showGrid", 小地图: "showMinimap", 自动保存: "autoSave" };
  const types = { 文本: "text", 数字: "number", 日期: "date", 单选: "select", 多选: "multi_select" };

  const swatches = {
    ...colors,
    橙: "#ff8000",
    青: "#00ffff",
    紫: "#8000ff",
    靛: "#4b0082",
    粉: "#ec4899",
    灰: "#808080",
  };
  const tools = { 画笔: "pen", 笔刷: "pen", 手写笔: "pen", 笔: "pen", 橡皮: "eraser", 橡皮擦: "eraser" };
  function parseControls(text) {
    const s = text.replace(/[ \t]/g, "").replace(/^(?:把|将)/, "");
    const opacity = s.match(
      /^(?:调整|调节|设置|修改)?(?:当前|这个|本)?(画布背景|画布|窗口背景|窗口|背景|文件树|工作空间树|第?[一二三四五六七八九十\d]+支画笔|当前画笔|画笔|笔刷)?的?(?:不?透明度|opacity)(?:调整|调节|设置|修改|改|调|设|变)?(?:成|到|为|至)?(\d{1,3}(?:\.\d+)?|0?\.\d+)([%％]?)$/i,
    );
    if (opacity) {
      const target = opacity[1] ?? "窗口";
      const amount = Number(opacity[2]);
      const alpha = opacity[3] || amount > 1 ? amount / 100 : amount;
      if (alpha > 1) return;
      if (target.includes("笔")) {
        const n = target.match(/[一二三四五六七八九十\d]+/)?.[0];
        return ["edit_sidebar", { brush: { index: n ? (digits[n] ?? Number(n)) : undefined, opacity: alpha } }];
      }
      return [
        "app_settings",
        { set: { [target.endsWith("树") ? "workspaceTreeOpacity" : "windowBackgroundAlpha"]: alpha } },
      ];
    }
    if (
      /^(?:在)?(?:右侧边栏|侧边栏|右侧栏|侧栏|右边栏)?(?:里|中|上)?(?:新增|新建|创建|加|添加|增加)(?:一组|一套)?(?:彩虹|七彩)(?:七种颜色|7种颜色|七色|7色|色)?的?(?:画笔|笔刷|手写笔)(?:到(?:右侧边栏|侧边栏|右侧栏|侧栏))?$/.test(
        s,
      )
    )
      return [
        "edit_sidebar",
        {
          pens: ["#FF0000", "#FF8000", "#FFFF00", "#00FF00", "#00FFFF", "#0000FF", "#8000FF"].map((color) => ({
            color,
          })),
          open: true,
        },
      ];
    const pick = s.match(
      /^(?:切换到?|用|选中|选择|启用|换成|使用)(?:右侧栏|侧边栏)?(?:第)?([一二三四五六七八九十]|\d{1,2})?(?:支|个|号|块)?(笔|笔刷|画笔|手写笔|橡皮擦?)$/,
    );
    if (pick) {
      const index = digits[pick[1]] ?? Number(pick[1] || 1);
      return [
        "edit_sidebar",
        tools[pick[2]] === "eraser"
          ? { useEraser: index }
          : { brush: { index: pick[1] ? index : undefined, activate: true } },
      ];
    }
    const patch = s.match(
      /^(?:当前|第?([一二三四五六七八九十]|\d{1,2})[号支])?(?:笔刷|画笔|手写笔)(?:的)?(?:颜色|粗细|宽度|笔宽)?(?:改为|改成|换成|调整至|调到|调成|设为|设置为)(?:([红黄蓝绿黑白橙青紫靛灰粉]色?|#[a-f\d]{6})|(\d{1,2})(?:px|像素)?)$/i,
    );
    if (patch) {
      const index = patch[1] ? (digits[patch[1]] ?? Number(patch[1])) : undefined;
      const value = patch[2];
      return [
        "edit_sidebar",
        { brush: { index, ...(value ? { color: swatches[value[0]] ?? value } : { width: Number(patch[3]) }) } },
      ];
    }
    if (
      /^(?:总结|汇总|整理|列出|生成)(?:一下)?(?:设置里(?:面)?的?|所有|全部)?(?:快捷键|热键)(?:速查表|清单)?(?:放|写|添加)?(?:到|在|入)(?:这个|当前|这张|绑定的)?画布[上中里]?$/.test(
        s,
      )
    )
      return ["shortcuts", { toCanvas: true }];
  }

  // Only combine clauses when every clause has a unique, explicit scope.
  function parseArrangement(text) {
    const parts = text.replace(/[ \t]/g, "").split(/(?:[，,；;、]|然后|并且|并|再)+/);
    const args = { scope: "all" };
    let sort = false;
    for (const part of parts) {
      const s = part.replace(
        /^(?:把|将)?(?:(?:当前|这个|这张|本|整张|绑定的)?(?:画布|会话)[里上中]?的?)?(?:把|将)?/,
        "",
      );
      if (
        /^(?:(?:解除|断开|删除|清除|清空|去掉|移除)(?:全部|所有)的?(?:节点)?(?:连接线|连线|连接)|(?:全部|所有)的?(?:节点)?(?:连接线|连线|连接)(?:都|全部)?(?:解除|断开|删除|清除|清空|去掉|移除))$/.test(
          s,
        )
      )
        args.disconnect = true;
      else if (
        /^(?:所有|全部)?空(?:白|的)?节点(?:都|统一)?(?:放在|放到|放入|归到|分到|分为|归为|放|分|归)(?:同一|一)(?:个)?组(?:里|中|内)?$/.test(
          s,
        )
      )
        args.groupEmpty = true;
      else {
        const m = s.match(
          /^(?:所有|全部)的?(?:文本)?节点按(?:照)?(创建时间|创建顺序|新建时间|修改时间|更新时间|名称|文字)(?:的)?(倒序|降序|升序|从早到晚|从晚到早)?(?:排列|排序|排布|排成|排)(?:在|到|成)?(坐标轴|横轴|横向|一行|纵轴|竖排|一列|时间轴|网格)?(?:上)?$/,
        );
        if (!m || sort) return;
        sort = true;
        args.order = /修改|更新/.test(m[1]) ? "updated" : /名称|文字/.test(m[1]) ? "text" : "created";
        args.descending = /倒序|降序|晚到早/.test(m[2]);
        args.layout = /纵轴|一列|竖排/.test(m[3])
          ? "column"
          : m[3] === "时间轴"
            ? "timeline"
            : m[3] === "网格"
              ? "grid"
              : "row";
      }
    }
    if (sort) return ["arrange_nodes", args];
    if (args.disconnect && !args.groupEmpty) return ["clear_edges", { scope: "all" }];
  }

  function parse(text) {
    const s = text
      .trim()
      .replace(/^(?:请)?(?:帮我)?\s*/, "")
      .replace(/[。！]$/, "");
    const folder =
      s.match(
        /^["“]?((?:[a-z]:[\\/]|\/)[^"”\r\n]+?)["”]?\s*(?:请)?(?:帮我)?(?:把|将)(?:这里|这|里面|文件夹里|目录里)(?:的)?(全部|所有|[一二两三四五六七八九十]张|\d{1,2}张)?(?:图片|图|照片)(?:放进来|导入|放入画布|导入画布|加到画布|添加到画布)$/i,
      ) ??
      s.match(
        /^(?:把|将)["“]?((?:[a-z]:[\\/]|\/)[^"”\r\n]+?)["”]?\s*(?:里面|里|中)?的(全部|所有|[一二两三四五六七八九十]张|\d{1,2}张)?(?:图片|图|照片)(?:放进来|导入|放入画布|导入画布|加到画布|添加到画布)$/i,
      );
    if (folder && !/[。？！,，；;]/.test(folder[1])) {
      const n = folder[2]?.replace("张", "");
      const expectedCount = n && !["全部", "所有"].includes(n) ? (digits[n] ?? Number(n)) : undefined;
      return ["import_images", { folder: folder[1].trim(), expectedCount }];
    }
    const file = s.match(
      /^(导入图片|导入文本|导入文件|导入|导出画布到|导出到)\s*[：:]?\s*["“]?((?:[a-z]:[\\/]|\/)[^"”\r\n]+?\.(?:png|jpe?g|webp|md|txt))["”]?$/i,
    );
    if (file) {
      const path = file[2];
      if (file[1].startsWith("导出")) return ["export_canvas", { path }];
      return /\.(?:md|txt)$/i.test(path) ? ["import_text", { path }] : ["import_images", { paths: [path] }];
    }
    // A mixed request must reach Harness before any canvas mutation.
    if (
      /(?:联网|上网|网上|网页|全网|在线)(?:搜|查|检索|获取|抓取|读取|核实|核对|找)|(?:搜|查|读取|打开|访问|抓取|根据|参考|总结|提取)\s*(?:https?:\/\/|该网页|这个网站)|\bweb_(?:search|fetch)\b/i.test(
        s,
      )
    )
      return;
    const direct = parseControls(s) ?? parseArrangement(s);
    if (direct) return direct;
    const report = s
      .replace(/\s/g, "")
      .replace(/^在(?:当前|这个|这张|绑定的)?画布[上里内中](.+)$/, "$1到画布")
      .match(
        /^(?:给我|帮我)?(?:把|将)?(?:总结|整理|汇总|归纳|梳理)?(?:一下|下)?(?:当前|现在的|软件的)?(?:和|与|关于)?(绘图|画图|手写|绘画|鼠标|工作空间|自动保存|外观)(?:相关|有关)?的?(?:设置|配置|偏好设置)(?:总结|整理|汇总|归纳|梳理)?(?:一下|下)?(?:并)?(?:写入|放到|放在|添加到|生成到|到|在)(?:当前|这个|这张|绑定的)?画布[上里内中]?$/,
      );
    if (report && /总结|整理|汇总|归纳|梳理|写入|放到|放在|添加到|生成到/.test(s)) {
      const topic =
        { 鼠标: "mouse", 工作空间: "workspace", 自动保存: "saving", 外观: "appearance" }[report[1]] ?? "drawing";
      return ["app_settings", { topic, toCanvas: true }];
    }
    const letters = s.match(
      /^(?:你|请你)?(?:帮我|给我)?(?:在(?:当前|这个|这张)?画布[上里内中]?)?(?:用|使用)(?:独立的?)?(?:(圆点|方块|[●■★◆○█])(?:的|作为)?)?(?:文本)?节点(?:在(?:当前)?画布[上里内中]?)?(?:摆出|拼出|排列出|排出|摆成|拼成)(?:一个词|这几个字|文字|字样|汉字)?\s*[：:]?\s*(?:“([^”]+)”|「([^」]+)」|"([^"]+)"|([\u3400-\u9fffA-Za-z0-9]+?))(?:二字|两个字)?$/,
    );
    if (letters) {
      const lettering = letters[2] ?? letters[3] ?? letters[4] ?? letters[5];
      if (
        /^[\u3400-\u9fffA-Za-z0-9]{1,8}$/.test(lettering) &&
        (!letters[5] ||
          (!/然后|并|再|之后|接着|顺便|不要|试试|选中|这些|刚才|上面|如下|下面|一个|几个|图案|形状|爱心|圆形|三角|矩形|正方|五角|星形|笑脸|名字|标题|可以|能否|怎么|什么|吗$/.test(
            lettering,
          ) &&
            /[：:]|一个词|文字|字样|汉字|二字$|两个字$/.test(s)))
      ) {
        const symbol = letters[1] === "方块" ? "■" : letters[1] === "圆点" ? "●" : letters[1];
        return ["create_nodes", { lettering, symbol }];
      }
    }
    const toggle = s.match(/^(打开|开启|显示|关闭|隐藏)(背景网格|网格|小地图|自动保存)$/);
    if (toggle && !(toggle[2] === "自动保存" && ["显示", "隐藏"].includes(toggle[1])))
      return ["edit_settings", { [toggles[toggle[2]]]: !["关闭", "隐藏"].includes(toggle[1]) }];
    const sequence = s.match(
      /^(?:在(?:当前|这张)?画布[上里内中]?)?(?:批量)?(?:创建|新建|添加|生成)(?:从)?\s*(0|[1-9]\d{0,8})\s*(?:到|至|[-~～])\s*(0|[1-9]\d{0,8})(?:的)?(?:连续)?数字节点(?:[，,]?每个数字一个节点)?$/,
    );
    if (sequence) {
      const first = Number(sequence[1]);
      const count = Number(sequence[2]) - first + 1;
      if (count > 1 && count <= 200)
        return ["create_nodes", { texts: Array.from({ length: count }, (_, i) => String(first + i)) }];
    }
    const ranges = s
      .replace(/\s+/g, "")
      .match(
        /^(?:(?:将|把|对)?(选中(?:的)?|刚才(?:创建|生成)的)?数字(?:节点)?)?(?:进行)?(?:分类|分组)[，,：:]?(\d{1,9})[-~～至到](\d{1,9})一组[，,]?(\d{1,9})[-~～至到](\d{1,9})一组[，,]?以此类推$/,
      );
    if (ranges) {
      const [start, mid, next, end] = ranges.slice(2).map(Number);
      if (start < mid && mid === next && mid - start === end - next)
        return [
          "classify_canvas",
          { interval: { start, step: mid - start }, selectedOnly: !!ranges[1]?.startsWith("选中") },
        ];
    }
    const grid = s.match(
      /^(?:把|将)\s*(?:刚才生成的|刚生成的)?(选中(?:的)?(?:中心)?节点|选中(?:的)?思维导图|[「“][^」”\r\n]+[」”]|[\w\u4e00-\u9fff -]{1,80}?)\s*(?:整理|转换|转)(?:进|到|成|为)\s*(?:一个|新的|一个新的)?(?:表头节点|画布表格节点|表格节点)$/,
    );
    if (grid && !/不要|取消|然后|并且|删除|覆盖|修改|已有|原有|多维表格|仪表/.test(grid[1])) {
      const from = grid[1].trim().replace(/^[「“]|[」”]$/g, "");
      if (from)
        return ["header_table", { from: /^选中(?:的)?(?:(?:中心)?节点|思维导图)$/.test(from) ? "selected" : from }];
    }
    const map = s.match(/^(?:整理|重排|重新排版)\s*(选中(?:的)?节点|[「“]([^」”\r\n]+)[」”](?:节点)?)\s*的思维导图$/);
    if (map) return ["expand_branch", { parent: map[2]?.trim(), reflow: true }];
    const branch = s.match(
      /^(?:整理|排好|重新排列|重新排版)\s*(选中(?:的)?节点|[「“]([^」”\r\n]+)[」”](?:节点)?)\s*(?:下的|的)?子节点$/,
    );
    if (branch) return ["expand_branch", { parent: branch[2]?.trim() }];
    const perChild = s.match(
      /^(?:给|为|在)\s*(选中(?:的)?节点|[「“]([^」”\r\n]+)[」”](?:节点)?)\s*(?:的|下的)?每个子节点(?:下|下面)?(?:各|再|各再)?(?:添加|新增|创建|新建)\s*([一二两三四五六七八九十]|[1-9]\d?)\s*个空白子节点$/,
    );
    if (perChild)
      return ["expand_branch", { parent: perChild[2]?.trim(), perChild: digits[perChild[3]] ?? Number(perChild[3]) }];
    const batch = s.match(
      /^(?:在(?:当前|这个)?画布上?)?(?:批量|分别)(?:创建|新建|添加)(?:独立)?(?:文本)?节点[：:]\s*([^\r\n。？！?；;]+)$/,
    );
    if (batch && !/然后|并且|并将|并把|再把|再将|连线|等$/.test(batch[1])) {
      const texts = batch[1].split(/[、,，]/).map((text) => text.trim());
      if (texts.length > 1 && texts.length <= 200 && texts.every(Boolean)) return ["create_nodes", { texts }];
    }
    const children = s.match(
      /^(?:在|给)\s*(选中(?:的)?节点|[「“]([^」”\r\n]+)[」”](?:节点)?)\s*(?:下|下面)?(?:添加|新增|创建)子节点[：:]\s*([^\r\n。！？；;]+)$/,
    );
    if (children && !/然后|并且|并将|并把|再把|再将|等$/.test(children[3])) {
      const texts = children[3].split(/[、,，]/).map((text) => text.trim());
      if (texts.length > 1 && texts.length <= 100 && texts.every(Boolean))
        return ["expand_branch", { parent: children[2]?.trim(), texts }];
    }
    const edgeScope = "(所有|全部|选中(?:的)?节点(?:之间|间)|选中|已选中)";
    const lines = "(?:的)?(?:连线|连接线|连接|边)";
    const remove = "(?:删除|删掉|删了|去掉|移除|清空|清除|断开|取消|解除)";
    const canvas = "(?:(?:当前|这个)?画布(?:上|中|里)?(?:的)?)?";
    const linked = s.match(/^(prg:\/\/open\?[^\s]+?)(?:[\s，,]+|(?=把|将))([\s\S]+)$/i);
    const command = (linked ? linked[2] : s).replace(/^(?:请)?(?:帮我)?\s*/, "");
    if (linked && /prg:\/\//i.test(command)) return;
    const compact = command.replace(/\s/g, "");
    if (linked) {
      if (/^(?:整理|重排|重新排版)(?:这个|该|此)?节点(?:的|下的)?(?:思维导图|导图)$/.test(compact))
        return ["expand_branch", { parent: linked[1], reflow: true }];
      const extend = compact.match(
        /^(?:按照节点当前的规律[，,]?)?(?:沿|延|给|为|在)?(?:(?:这个|该|此)节点(?:下的|的)?)?每个子节点(?:下|下面)?(?:各|再|各再)?(?:添加|新增|创建|新建)([一二两三四五六七八九十]|[1-9]\d?)个空白子节点$/,
      );
      if (extend) return ["expand_branch", { parent: linked[1], perChild: digits[extend[1]] ?? Number(extend[1]) }];
    }
    const subject = command.match(
      /^(?:把|将)?\s*(这个节点|该节点|此节点|当前节点|选中(?:的)?节点|[「“]([^」”\r\n]+)[」”](?:节点)?)\s*(?:下的|下面的|下|的)?\s*(?=(?:所有|全部)?(?:连线|连接线|箭头|思维导图|导图))/,
    );
    if (linked && subject && !/^(这个|该|此|当前)节点$/.test(subject[1])) return;
    const direction = (subject ? command.slice(subject[0].length).replace(/\s/g, "") : compact)
      .replace(
        /^(把|将)?(?:当前|这个|本|这张|整个|整张|绑定的)?(?:会话(?:绑定的?画布)?|画布)(?:上|中|里|内)?的?/,
        "$1画布",
      )
      .replace(/节点(?=连线|连接线|箭头)/, "")
      .replace(/(向[上下左右]|朝[上下左右])的$/, "$1")
      .replace(/(?:朝向|指向|往)([上下左右])/, "向$1")
      .match(
        /^(?:把|将)?((?:当前|这个|本)?画布(?:上|中|里)?的?)?(所有|全部|选中(?:的)?节点(?:之间|间))?的?(?:连线|连接线|箭头|思维导图|导图)(?:的?方向)?(全部|都|全|统一)?(?:改成|改为|设为|设置为|调整为|变成|朝|改|排成|调整成)?(向[上下左右]|朝[上下左右]|从上到下|从下到上|从左到右|从右到左|自上而下|自下而上)(?:的?布局|排列|排版)?([，,]?不(?:要)?(?:移动节点|改变节点位置|动节点))?$/,
      );
    if (direction && (linked || subject || direction[1] || direction[2] || direction[3])) {
      const scoped = !!(linked || subject);
      if (scoped && (direction[1] || direction[2]?.includes("节点"))) return;
      const parent = linked?.[1] ?? subject?.[2]?.trim();
      const directions = { 上: "up", 下: "down", 左: "left", 右: "right" };
      return [
        "orient_edges",
        {
          scope: scoped ? "branch" : direction[2]?.includes("节点") ? "between_selected" : "all",
          ...(parent ? { parent } : {}),
          direction: directions[direction[4].at(-1)],
          ...(direction[5] ? { anchorsOnly: true } : {}),
        },
      ];
    }
    const edges =
      s.match(new RegExp("^" + remove + canvas + edgeScope + lines + "$")) ??
      s.match(new RegExp("^(?:把|将)?" + canvas + edgeScope + lines + "(?:全部|都|全)?" + remove + "$"));
    if (edges) {
      const scope = /节点/.test(edges[1]) ? "between_selected" : /选中/.test(edges[1]) ? "selected" : "all";
      return ["clear_edges", { scope }];
    }
    if (
      new RegExp("^(?:把|将)?" + canvas + "(?:连线|连接线)(?:全部|都|全)" + remove + "$").test(s) ||
      new RegExp("^清空" + canvas + "(?:连线|连接线)$").test(s)
    )
      return ["clear_edges", { scope: "all" }];
    const color = s.match(
      /^(?:把|将)?(选中|全部|所有)(?:的)?(?:文本)?节点(?:的?颜色)?(?:改成|改为|设为|变成|涂成)([红蓝绿黄黑白]色?|#[\da-f]{6})$/i,
    );
    if (color) {
      const scope = color[1] === "选中" ? "selected" : "all";
      return ["edit_nodes", { apply: { scope, color: colors[color[2][0]] ?? color[2] } }];
    }
    const move = s.match(
      /^(?:把|将)?选中(?:的)?(?:文本)?节点(?:向|往)([上下左右])(?:移动|平移|移)(\d{1,5})(?:像素|px)?$/i,
    );
    if (move && Number(move[2]) > 0) {
      const axis = "左右".includes(move[1]) ? "dx" : "dy";
      const delta = Number(move[2]) * ("左上".includes(move[1]) ? -1 : 1);
      return ["edit_nodes", { apply: { scope: "selected", [axis]: delta } }];
    }
    const replace = s.match(/^(?:把|将)?(选中|全部|所有)(?:的)?(?:文本)?节点(?:中|里)的“([^”]+)”替换为“([^”]*)”$/);
    if (replace)
      return [
        "edit_nodes",
        { apply: { scope: replace[1] === "选中" ? "selected" : "all", find: replace[2], replacement: replace[3] } },
      ];
    const create = s.match(/^(?:创建|新建)(?:一个)?(文本节点|节点|文件夹)[：:]\s*([^\r\n，。；！?？]+)$/);
    if (create && !/然后|并且|并将|并把|再把/.test(create[2]))
      return create[1] === "文件夹"
        ? ["organize_tree", { folders: [create[2]] }]
        : ["create_nodes", { texts: [create[2]] }];
    const col = s.match(
      /^(?:给|为)?多维表格(?:新增|添加|新建)(?:一个)?(文本|数字|日期|单选|多选)列[：:]\s*([^\r\n，。；！?？]+)$/,
    );
    if (col && !/然后|并|再/.test(col[2])) return ["edit_table", { add: [{ name: col[2], type: types[col[1]] }] }];
  }

  let pending;
  let banner;
  function status(message, error = false) {
    banner?.remove();
    const el = document.createElement("div");
    banner = el;
    el.setAttribute("role", error ? "alert" : "status");
    el.style.cssText =
      "position:fixed;top:10px;left:5%;max-width:90%;padding:8px 12px;border:1px solid;border-radius:8px;background:Canvas;color:CanvasText;z-index:2147483647;font-size:13px;overflow-wrap:anywhere";
    el.textContent = message;
    el.onclick = () => el.remove();
    document.body.append(el);
    setTimeout(() => el.remove(), error ? 9000 : 4000);
  }
  window.__fluxQuickReply = (id, result) => {
    if (!pending || pending.id !== id) return;
    const { editor, text, start, timer, sessionId } = pending;
    clearTimeout(timer);
    pending = undefined;
    const raw = result.content[0].text;
    if (result.isError) return status(raw, true);
    const data = JSON.parse(raw);
    const count = data.arranged ?? data.created ?? data.updated ?? data.completed ?? data.added ?? data.deletedCount;
    status(
      "Flux Graph · " +
        (data.arranged != null && data.remainingEdges != null
          ? "已排列 " +
            data.arranged +
            " 个节点，空节点分组 " +
            data.grouped +
            " 个，已解除 " +
            data.deletedCount +
            " 条连线，剩余 " +
            data.remainingEdges +
            " 条"
          : data.changes?.[0]?.key === "windowBackgroundAlpha"
            ? "窗口透明度 " + Math.round(data.changes[0].value * 100) + "%"
            : data.cards && data.settingsChanged === false
              ? data.title + " · 已生成 " + data.cards.length + " 张卡片 · 本地完成，0 模型 token"
              : data.lettering
                ? "已用 " + count + " 个节点摆出「" + data.lettering + "」"
                : data.intervals
                  ? data.nodes + " 个数字已分为 " + data.frames.length + " 组，最后一个区间包含上限 " + data.upper
                  : data.orientation
                    ? data.edges +
                      " 条连线向" +
                      data.orientation +
                      "，移动 " +
                      data.moved +
                      " 个节点" +
                      (data.portsOnly ? "，其中 " + data.portsOnly + " 条仅调整锚点" : "")
                    : "已完成" + (count != null ? " " + count + " 项" : "")) +
        (data.skipped ? "，跳过 " + data.skipped + " 项" : "") +
        " · " +
        ((performance.now() - start) / 1000).toFixed(1) +
        " s",
    );
    const unchanged = () =>
      editor.isConnected &&
      sessionOf(editor) === sessionId &&
      editor.textContent === text &&
      !editor.querySelector('[contenteditable="false"],img');
    if (!unchanged()) return;
    editor.focus();
    const selection = window.getSelection();
    if (document.activeElement !== editor) return;
    if (!document.execCommand("selectAll")) selection.selectAllChildren(editor);
    // Lexical owns the draft. A DOM-only delete is reverted on its next render.
    // Let selectionchange reach the editor before requesting the deletion.
    setTimeout(() => {
      if (
        !unchanged() ||
        document.activeElement !== editor ||
        selection.isCollapsed ||
        !editor.contains(selection.anchorNode) ||
        !editor.contains(selection.focusNode) ||
        selection.toString().replace(/[\r\n]/g, "") !== text.replace(/[\r\n]/g, "")
      )
        return;
      const remove = new InputEvent("beforeinput", {
        inputType: "deleteContentBackward",
        bubbles: true,
        cancelable: true,
      });
      if (editor.dispatchEvent(remove) && unchanged()) document.execCommand("delete");
    }, 50);
  };

  function submit(event, editor) {
    if (!event.isTrusted || !editor) return;
    const sessionId = sessionOf(editor);
    if (!sessionId) return;
    const text = editor.textContent;
    const action =
      text.length <= 1000 && !editor.querySelector('[contenteditable="false"],img') && parse(editor.innerText || text);
    if (!action) {
      if (text.trim()) {
        const tokens = Array.from(text.matchAll(/@Flux\[([\da-f-]{36})\]/gi), (match) => match[1]);
        const refs = tokens.length > 128 ? "overflow" : tokens.join(",");
        clearTimeout(settled);
        settled = undefined;
        measuring = { id: sessionId, start: performance.now(), token: crypto.randomUUID(), busy: false };
        location.assign(
          "/__flux_graph__/prepare?" + new URLSearchParams({ key, sessionId, refs, sample: measuring.token }),
        );
      }
      return;
    }
    event.preventDefault();
    event.stopImmediatePropagation();
    if (pending) return;
    const id = "local:" + crypto.randomUUID();
    const timer = setTimeout(() => {
      pending = undefined;
      status("未收到执行结果，请检查画布后再操作。", true);
    }, 110000);
    pending = { editor, text, id, timer, sessionId, start: performance.now() };
    const [name, input] = action;
    const query = new URLSearchParams({ key, request: JSON.stringify({ id, name, input, sessionId }) });
    location.assign("/__flux_graph__/quick?" + query);
  }
  window.addEventListener(
    "keydown",
    (e) => {
      if (e.isTrusted && e.key === "@" && !e.isComposing && !e.ctrlKey && !e.metaKey && !e.altKey) {
        const editor = e.target.closest?.(editorSelector);
        const sessionId = sessionOf(editor);
        if (sessionId && (!editor.textContent.trim() || /\s$/.test(editor.textContent))) {
          e.preventDefault();
          e.stopImmediatePropagation();
          location.assign("/__flux_graph__/mention?" + new URLSearchParams({ key, sessionId }));
          return;
        }
      }
      if (
        e.key === "Enter" &&
        !e.shiftKey &&
        !e.altKey &&
        !e.metaKey &&
        !e.ctrlKey &&
        !e.isComposing &&
        e.keyCode !== 229
      )
        submit(e, e.target.closest?.(editorSelector));
    },
    true,
  );
  window.addEventListener(
    "click",
    (e) => {
      const link = e.target.closest?.("a[href]:not([download])");
      if (e.isTrusted && link && /^https?:$/.test(link.protocol) && link.origin !== location.origin) {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (!link.username && !link.password)
          location.assign("/__flux_graph__/external?" + new URLSearchParams({ key, url: link.href }));
        return;
      }
      const button = e.target.closest?.("button");
      if (!button || !/^(发送|发送消息|Send|Send message)$/i.test(button.getAttribute("aria-label") || button.title))
        return;
      const visible = Array.from(document.querySelectorAll(editorSelector)).filter((el) => el.getClientRects().length);
      if (visible.length === 1) submit(e, visible[0]);
    },
    true,
  );
})();
