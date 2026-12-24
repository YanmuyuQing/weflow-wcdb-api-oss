# WeFlow 6.3.1 朋友圈、年度报告及 macOS 窗口回归检查

本目录的 JavaScript 和 CSS 由 `scripts/patch_weflow_reports.py` 嵌入本机应用的副本。脚本检查应用版本、ASAR 头、12 个目标资源的 SHA-256 和匹配位置。它只支持前序修复完成后的特定 6.3.1 构建。遇到不同构建时，需要重新核对宿主代码和接口。

## 数据口径

- 排行按动态 ID 去重，同一账号在一条动态上的点赞只算一次。保留 `likes` 显示名数组，用 `likeUsers` 区分同名账号。缺少账号标识的旧记录只能按名称统计。
- 排行专用请求在数据库 Worker 内只保留动态编号、时间和互动人，不向界面传输动态正文、完整 XML、评论正文和媒体。每页 100 条，不影响普通浏览和导出的字段。个人动态对原始行数和去重后的显示条数分别计数。遇到重复页或查询中断时保留之前的结果，暂停自动加载并提供手动重试。视频先取封面，无法显示时再尝试原文件。
- 联系人列表先显示缓存，随后向主进程核对全部条数。一个账号的内存缓存有效期为 5 分钟，点击“从头刷新”可立即重算。查询失败或取消时保留原结果，完成排行后以本次扫描的动态数为准。
- 年度收到和送出的赞按本机可识别账号及动态的发布时间统计，排除自赞。总次数单独累计，不受前十名限制。未同步到本机的记录不在统计范围内。
- 私聊月份使用 1 到 12。通用汇总继续按年月分组。年度热力图从周一开始，凌晨时段为本地时间 0 时至 6 时前。
- 一小时以上的空档（严格大于 3600 秒）开始一次新对话。统计对方发言后本人首次回复的用时，排除同秒和超过一小时的回复。连续天数按本地日历计算。

## 图片与预览

- 聊天图片优先使用原有索引。识别消息记录和附件文件名中的 32 位文件标识，读取失败时检查当前账号、会话和月份中同标识的普通图、气泡图及缩略图。沿用现有图片服务，拒绝通过不可信路径、符号链接或相近的发送时间拼接回退文件。
- macOS 可使用独立的 `weflow-image-frame` 辅助程序处理现有读取服务交出的 HEVC 静态帧。程序从标准输入接收一个视频帧，借助 VideoToolbox 和 Core Image 转成 JPEG。没有目录、账号或密钥参数。并发最多两个进程，输入上限 32 MiB，像素上限 4,800 万。无法转换时保留原有处理流程和已存在的预览。
- 只有与该条媒体地址匹配的 XML 才能补充候选封面。最多使用两个微信媒体域名的备用地址，保留每个地址自己的参数。视频获取为等待响应和传输停滞分别设置超时，连接中断后清理本次创建的临时文件。
- 朋友圈工具栏的“检查媒体”按页核对可见动态的媒体地址与缓存文件名。微信缓存候选和备用地址是重叠的线索，不能作为预览成功数。该操作不会读取图片内容或联网。关闭面板即停止，切换账号后旧结果无效。缓存命中仅表示存在记录，媒体能否显示需要单独打开确认。
- “核对并补全本地缓存”单独触发文件内容比对，仅检查当前账号微信缓存里的普通视频、视频封面和本账号动态引用的 WeFlow 缓存。依据媒体记录自己声明的文件校验值和类型匹配。跳过符号链接、未完成文件、没有本地数据块的云端占位文件及超过 128 MiB 的单个文件。普通缓存单次最多比对 1,500 个文件、512 MiB，最多补全 64 项、512 MiB。仅在 WeFlow 缓存目录新增副本，禁止覆盖现有文件。不会写入微信目录。
- 同一手动检查还会通过应用已有的图片服务比对本账号微信朋友圈的本机图片，每次最多 2,500 个文件、256 MiB。只有校验值一致且类型受支持的图片可以按需显示。对应关系保存在当前进程内，打开图片时重新核对账号和文件，不批量保存这些微信图片。重新启动后需要重新核对。没有配置图片服务时跳过此项。
- 手动点击“联网核验封面”后才会对微信图片域名发送小范围请求。每批至多两个请求，上限为个人 1,500 项和其他动态 200 项，其他动态每隔 140 项抽取一项。跳过非指定域名和视频，遇到限流、连续异常或切换账号时停止。该检查只能判断服务响应，不能证明图片可解码。不会自动获取全部原件。
- 保持原有带签名地址的路径与参数。只对允许的微信媒体地址在 TLS 失败时尝试一次独立的 Electron 会话，沿用证书检查、禁止自动重定向和发送 Cookie。
- 加载失败的预览会区分封面与原文件的状态。界面只展示允许的分类和 HTTP 状态码，隐藏原始错误、访问参数和文件路径。

## macOS 窗口

主窗口、图片、视频、聊天记录、独立会话、账号向导、协议和报错核对使用系统窗口按钮。预留的左侧空间跟随系统提供的标题栏范围。保留原有的关闭确认、托盘行为和窗口拖动区域。年度、双人报告中的返回首页只切换页面。启动画面、通知浮窗及其他系统的窗口配置保持原样。

## 验证

先按根目录说明构建 macOS 库。以下操作使用临时测试数据，不需要个人微信资料。原生测试要求同目录有配套的 `libWCDB.dylib`，并可加载 zstd。在仓库根目录执行以下命令。

```sh
cp deps/macos/universal/libWCDB.dylib build-macos/
export WEFLOW_API_LIB="$PWD/build-macos/libwcdb_api.dylib"
python3 tests/test_sns_media_parser.py
cmake --build build-macos --target weflow-image-frame
export WEFLOW_FRAME_TEST_BIN="$PWD/build-macos/weflow-image-frame"
node --test tests/test_moments_ranking.mjs tests/test_macos_windows.mjs tests/test_media_previews.mjs tests/test_chat_frame.mjs
python3 -m unittest discover -s tests -p 'test_*.py'
TZ=America/New_York python3 tests/test_report_integration.py
TZ=Asia/Kathmandu python3 tests/test_report_integration.py
python3 tests/benchmark_reports.py "$WEFLOW_API_LIB" --repeats 7
```

基准测试创建 40 个会话、12 万条消息和 3000 条动态。各项以毫秒表示，去掉首次预热后取中位数。分组计数与逐页计数分别测量，年度朋友圈统计包含实际的互动解析。

## 验证应用副本

可选的 Worker 测试读取匹配的原应用包，提取经校验的报告和 WCDB Worker，并针对临时账号运行。请将 `NODE_PATH` 设为包含 koffi 的绝对模块目录。验证环境使用 Node 24 和 koffi 3。

```sh
export WEFLOW_TEST_APP=/Applications/WeFlow.app
python3 tests/test_report_worker.py
python3 scripts/patch_weflow_reports.py --app "$WEFLOW_TEST_APP" --check
python3 scripts/patch_weflow_reports.py --app "$WEFLOW_TEST_APP" --output-dir artifacts/report-stage
node tests/test_agent_tool_stream.mjs --after artifacts/report-stage/app.asar
```

在 macOS 测试副本中安装与目标架构一致的辅助程序。使用包含原始应用副本的临时目录，后续安装前还需核对所有资源摘要。没有设置环境变量时会跳过使用真实 VideoToolbox 的测试。

```sh
dest="$PWD/artifacts/WeFlow.app/Contents/Resources/resources/image/macos"
test -d "$PWD/artifacts/WeFlow.app/Contents/Resources" || exit 1
mkdir -p "$dest"
install -m 755 "$WEFLOW_FRAME_TEST_BIN" "$dest/weflow-image-frame"
codesign --verify --strict "$dest/weflow-image-frame"
```

输出目录中的 `app.asar` 和 `Info.plist` 需与新构建的原生库配套，并在应用副本上核对签名、启动和原有的钥匙串访问。更换启动程序的签名可能引发新的钥匙串授权提示。脚本不覆盖安装目录。测试 UI 时可用同秒发布的 121 条动态核对排行、列表和导出的条数，并检查空年份、长昵称、常用语和全部 11 张导出图片。

在 macOS 上检查主窗口左上角的系统按钮、侧栏开关、标题栏拖动、双击缩放、全屏切换和最小化。检查 400 点宽图片窗口、420 点宽独立会话、深浅色模式和报告返回按钮。报告导出图不应出现窗口控件。
