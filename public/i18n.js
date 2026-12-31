export const LOCALE_STORAGE_KEY = "codex-webui-locale";
export const LOCALE_PREFERENCES = Object.freeze(["system", "zh-CN", "en"]);

const ZH_CN = Object.create(null);

Object.assign(ZH_CN, {
  "Only loaded messages are included.": "仅显示已加载消息中的结果。",
  "Load earlier messages": "加载更早的消息",
  "Loading earlier messages…": "正在加载更早的消息…",
  "Could not load earlier messages": "加载更早的消息失败，请重试",
  "Retry loading earlier messages": "加载失败，点击重试",
  "Loading more chats…": "正在加载更多对话…",
  "Load more chats": "加载更多对话",
  "Retry loading chats": "重试加载对话",
  "Could not load more chats": "无法加载更多对话",
  "Refresh": "刷新",
  "Log in": "登录",
  "Log out": "退出登录",
  "Password": "密码",
  "Confirm password": "确认密码",
  "Set a LAN password": "设置局域网密码",
  "New password": "新密码",
  "Set password": "设置密码",
  "Setting password…": "正在设置密码…",
  "Logging in…": "正在登录…",
  "Password must be at least 12 characters": "密码至少需要 12 个字符",
  "Passwords do not match": "两次输入的密码不一致",
  "A password was already set. Log in to continue.": "密码已设置，请登录后继续。",
  "Unable to set the password": "无法设置密码",
  "Unable to log in": "无法登录",
  "Codex WebUI login": "Codex WebUI 登录",
  "Codex WebUI password setup": "Codex WebUI 密码设置",
  "New task": "新任务",
  "New chat": "新对话",
  "New tab": "新标签页",
  "Search": "搜索",
  "Search chats": "搜索对话",
  "Close search": "关闭搜索",
  "Projects": "项目",
  "Project": "项目",
  "Tasks": "任务",
  "Loading conversation…": "正在加载对话…",
  "No conversation history loaded. Send a message to continue.": "暂无对话记录，发送消息即可继续。",
  "Could not load history. Send a message to start fresh.": "无法加载历史记录。可以发送消息重新开始。",
  "Uploading attachments…": "正在上传附件…",
  "Could not load chats": "无法加载对话列表",
  "Connecting": "正在连接",
  "Connecting to Codex": "正在连接 Codex",
  "Connecting to Codex…": "正在连接 Codex…",
  "Codex connected": "Codex 已连接",
  "Settings": "设置",
  "Profile": "个人资料",
  "Usage": "用量",
  "Loading files…": "正在加载文件…",
  "This folder is empty": "此文件夹为空",
  "Could not load files": "无法加载文件",
  "Download": "下载",
  "Close preview": "关闭预览",
  "File preview": "文件预览",
  "Loading preview…": "正在加载预览…",
  "Showing the first 512 KiB. Download for the full file.": "仅显示前 512 KiB。请下载完整文件。",
  "This file is empty": "此文件为空",
  "File preview could not be loaded": "无法加载文件预览",
  "No project folder for this chat": "此对话没有项目文件夹",
  "5 hours": "5 小时",
  "Weekly": "每周",
  "{window}: {percent} remaining": "{window}：剩余 {percent}",
  "Keyboard shortcuts": "键盘快捷键",
  "Help": "帮助",
  "Open profile menu": "打开个人资料菜单",
  "Open settings": "打开设置",
  "Toggle sidebar": "切换侧边栏",
  "Toggle bottom panel": "切换底部面板",
  "Toggle terminal panel": "切换终端面板",
  "Toggle summary": "切换摘要",
  "Toggle side panel": "切换右侧面板",
  "What can I help?": "我能帮你做些什么？",
  "Do anything": "交给 Codex 处理",
  "Ask for follow-up changes": "继续追问或提出修改要求",
  "Ask for follow up changes or @ to tag an agent": "继续追问或使用 @ 提及子任务",
  "Task prompt": "任务输入",
  "Composer suggestions": "输入建议",
  "Attached context": "已附加的上下文",
  "Attach files": "附加文件",
  "Start dictation": "开始听写",
  "Send message": "发送消息",
  "Steer": "插入消息",
  "Stop": "停止",
  "Change permissions": "更改权限",
  "Ask for approval": "请求审批",
  "How should Codex actions be approved?": "Codex 的操作应如何审批？",
  "Context usage": "上下文用量",
  "Reasoning effort": "思考强度",
  "Loading models…": "正在加载模型…",
  "Could not load models": "无法加载模型列表",
  "Search models…": "搜索模型…",
  "No matching models": "没有匹配的模型",
  "Refresh models": "刷新模型",
  "Retry": "重试",
  "Not in current catalog": "不在当前模型列表中",
  "Fixed reasoning effort": "当前模型不支持调整思考强度",
  "Connecting to Codex… Please wait.": "正在连接 Codex，请稍候。",
  "Drop files to attach": "松开以附加文件",
  "Minimal": "最低",
  "Low": "低",
  "Medium": "中",
  "High": "高",
  "Extra High": "极高",
  "Max": "最大",
  "Ultra": "超高",
  "Review": "审阅",
  "Terminal": "终端",
  "Browser": "浏览器",
  "Files": "文件",
  "Side task": "子任务",
  "Side tasks": "子任务",
  "Summary": "摘要",
  "Environment": "环境",
  "Scheduled": "计划任务",
  "Computer Use": "电脑操作",
  "Computer use": "电脑操作",
  "Plan": "计划",
  "Sources": "来源",
  "Local workspace": "本地工作区",
  "Remote workspace": "远程工作区",
  "No project": "无项目",
  "No changes yet": "暂无更改",
  "Changes made by Codex will appear here.": "Codex 所做的更改会显示在这里。",
  "Switch to split diff": "切换到并排差异",
  "Switch to unified diff": "切换到统一差异",
  "Toggle word wrap": "切换自动换行",
  "Enable word wrap": "启用自动换行",
  "Disable word wrap": "关闭自动换行",
  "Collapse all diffs": "折叠所有差异",
  "Expand all diffs": "展开所有差异",
  "Undo changes": "撤销更改",
  "Reapply changes": "重新应用更改",
  "Changes reverted": "更改已撤销",
  "Changes reapplied": "更改已重新应用",
  "Undo": "撤销",
  "Reapply": "重新应用",
  "Reverted": "已撤销",
  "View changes": "查看变更",
  "Show less": "收起",
  "Edited {count} file": "已编辑 {count} 个文件",
  "Edited {count} files": "已编辑 {count} 个文件",
  "Show all {count} files": "显示全部 {count} 个文件",
  "This task is currently running in another Codex app or CLI. Close it there, then try again.": "此任务正在另一个 Codex 应用或 CLI 中运行。请先在那里关闭或结束任务，然后重试。",
  "This task could not be found. Refresh the task list and try again.": "找不到此任务。请刷新任务列表后重试。",
  "Delete thread": "删除任务",
  "Delete thread “{title}”": "删除任务“{title}”",
  "Delete “{title}”? This permanently deletes the thread and its descendants.": "删除“{title}”？这将永久删除此任务及其子任务。",
  "Thread deleted": "任务已删除",
  "Could not delete thread": "无法删除任务",
});

Object.assign(ZH_CN, {
  "General": "通用",
  "Appearance": "外观",
  "Configuration": "配置",
  "Personal": "个人",
  "Integrations": "集成",
  "Coding": "编程",
  "Archived": "已归档",
  "Archived chats": "已归档的对话",
  "Plugins": "插件",
  "Skills": "技能",
  "Connections": "连接",
  "Cloud preferences": "云端偏好设置",
  "Cloud environments": "云端环境",
  "Code review": "代码审阅",
  "Git": "Git",
  "Hooks": "钩子",
  "Worktrees": "工作树",
  "Back to app": "返回应用",
  "Back to settings": "返回设置",
  "Search settings": "搜索设置",
  "Search settings…": "搜索设置…",
  "Clear settings search": "清除设置搜索",
  "No results found": "未找到结果",
  "Permissions": "权限",
  "Auto-review": "代我审批",
  "Show “Approve for me” in the composer": "在输入框中显示“代我审批”",
  "Full access": "完全访问权限",
  "Show unrestricted access in the composer": "在输入框中显示不受限制的访问权限",
  "Selected mode": "所选模式",
  "Permission mode used for new turns": "新任务使用的权限模式",
  "Working folder used for new chats": "新对话使用的工作文件夹",
  "Notifications": "通知",
  "Task notifications": "任务通知",
  "Show a browser notification when a task completes": "任务完成时显示浏览器通知",
  "Task completed": "任务完成",
  "Browser notifications are blocked": "浏览器通知已被阻止",
  "Theme": "主题",
  "Color scheme": "配色方案",
  "Light": "浅色",
  "Dark": "深色",
  "System": "系统",
  "Language": "语言",
  "Interface language": "界面语言",
  "System default": "跟随系统",
  "Interface scale": "界面缩放",
  "Default": "默认",
  "Model": "模型",
  "Approval": "审批",
  "Web search": "网页搜索",
  "Automatic": "自动",
  "Installed plugins": "已安装的插件",
  "Plugin sources": "插件来源",
  "Installed skills": "已安装的技能",
  "Not configured": "未配置",
  "Browser access": "浏览器访问",
  "Network access": "网络访问",
  "Inherited from permissions": "继承自权限设置",
  "Connected services": "已连接的服务",
  "Diff view": "差异视图",
  "Unified": "统一",
  "Branch format": "分支格式",
  "Environments": "环境",
  "Review instructions": "审阅说明",
  "Git integration": "Git 集成",
  "Configured hooks": "已配置的钩子",
  "Worktree behavior": "工作树行为",
  "Turn on Full Access?": "启用完全访问权限？",
  "Codex will be able to run commands, use the internet, and create and edit files anywhere on this computer without your permission.": "Codex 无需再次获得许可，即可运行命令、使用互联网，并在这台电脑的任意位置创建和编辑文件。",
  "Files and folders": "文件和文件夹",
  "Read, create, modify, upload, or delete files anywhere on this computer": "读取、创建、修改、上传或删除这台电脑任意位置的文件",
  "Terminal commands": "终端命令",
  "Run commands, install software, and change system settings": "运行命令、安装软件和更改系统设置",
  "Internet and connected apps": "互联网和已连接的应用",
  "Access websites, send data, and use enabled plugins": "访问网站、发送数据并使用已启用的插件",
  "Cancel": "取消",
  "Confirm": "确认",
  "Ready": "就绪",
  "Browser navigation": "浏览器导航",
  "Go back": "后退",
  "Go forward": "前进",
  "Refresh page": "刷新页面",
  "Browser URL": "浏览器网址",
  "Enter URL": "输入网址",
  "Go to URL": "打开网址",
  "Open in new tab": "在新标签页打开",
  "Enter a URL to browse": "输入网址开始浏览",
  "Pages stay in their original site context. Some sites do not allow embedding.": "网页会保留原站点上下文，部分网站不允许嵌入显示。",
  "Loading page…": "正在加载页面…",
  "Page could not be embedded": "无法嵌入此页面",
  "Open externally": "在外部打开",
  "Embedded browser page": "嵌入式浏览器页面",
  "Bottom panel": "底部面板",
  "Close bottom panel": "关闭底部面板",
  "Close panel": "关闭面板",
  "Close summary": "关闭摘要",
  "Open side panel tab": "打开右侧面板标签页",
  "Task side panel": "任务右侧面板",
  "Image": "图片",
  "Image unavailable": "图片不可用",
  "Open original": "打开原图",
  "Close image viewer": "关闭图片查看器",
  "Image could not be loaded.": "无法加载图片。",
});

Object.assign(ZH_CN, {
  "Working": "正在处理",
  "Completed": "已完成",
  "Tool failed": "工具调用失败",
  "Thinking": "思考中",
  "Thought": "已思考",
  "Running command": "正在运行命令",
  "Ran command": "已运行命令",
  "Ran a command": "已运行命令",
  "Command failed": "命令运行失败",
  "Editing files": "正在编辑文件",
  "Edited a file": "已编辑 1 个文件",
  "File edit failed": "文件编辑失败",
  "Reading": "正在读取",
  "Read": "已读取",
  "Searching": "正在搜索",
  "Searched": "已搜索",
  "Listing": "正在列出",
  "Listed": "已列出",
  "Viewing images": "正在查看图片",
  "Viewed image": "已查看图片",
  "Viewed images": "已查看图片",
  "Image view failed": "图片查看失败",
  "Searching the web": "正在搜索网页",
  "Searched the web": "已搜索网页",
  "Search failed": "搜索失败",
  "Starting side task": "正在启动子任务",
  "Started side task": "已启动子任务",
  "Sending input to side task": "正在向子任务发送消息",
  "Sent input to side task": "已向子任务发送消息",
  "Resuming side task": "正在恢复子任务",
  "Resumed side task": "已恢复子任务",
  "Waiting for side tasks": "正在等待子任务",
  "Waited for side tasks": "已等待子任务",
  "Closing side task": "正在关闭子任务",
  "Closed side task": "已关闭子任务",
  "Updating side task": "正在更新子任务",
  "Updated side task": "已更新子任务",
  "Side task failed": "子任务失败",
  "Side task interrupted": "子任务已中断",
  "Side task active": "子任务正在运行",
  "Side task started": "子任务已启动",
  "Waiting for approval": "正在等待审批",
  "Worked": "处理过程",
  "Activity failed": "操作失败",
  "Read files": "已读取文件",
  "Ran commands": "已运行命令",
  "Edited files": "已编辑文件",
  "No output": "无输出",
  "Success": "成功",
  "Failed": "失败",
  "Stopped": "已停止",
  "Stopped command": "已停止命令",
  "Waiting for patch details…": "正在等待补丁详情…",
  "No patch details": "无补丁详情",
  "Plan mode": "规划模式",
  "Approve for me": "代我审批",
  "Always ask for permission before editing external files or using the internet": "编辑工作区外的文件或使用互联网前始终请求许可",
  "Only ask for actions detected as potentially unsafe": "仅在检测到可能不安全的操作时请求许可",
  "Not allowed by managed settings": "受管理设置限制，无法使用",
  "Custom": "自定义",
  "Custom (config.toml)": "自定义（config.toml）",
  "Custom permissions": "自定义权限",
  "Custom permission profile": "自定义权限配置",
  "Uses permissions defined in config.toml": "使用 config.toml 中定义的权限",
  "Unrestricted access to the internet and any file on your computer": "不受限制地访问互联网和此电脑上的任意文件",
  "API key mode": "API 密钥模式",
  "Codex account": "Codex 账户",
  "Reasoning": "思考强度",
  "Select model": "选择模型",
  "Back": "返回",
  "No matching tasks": "没有匹配的任务",
  "No subfolders": "没有子文件夹",
  "Loading folders…": "正在加载文件夹…",
  "No folder selected": "尚未选择文件夹",
  "Use this folder": "使用此文件夹",
  "Choose where new tasks should work.": "选择新任务的工作位置。",
  "None": "无",
  "Don't work in a project": "不在项目中工作",
  "Parent folder": "上一级文件夹",
  "Go": "前往",
  "Side tasks started by this chat will appear here.": "此对话启动的子任务会显示在这里。",
  "No side tasks": "没有子任务",
  "Choose or switch the local project folder available to this WebUI.": "选择或切换此 WebUI 可访问的本地项目文件夹。",
  "Choose project folder": "选择项目文件夹",
  "Open Browser from the right panel to keep it beside the chat.": "请从右侧面板打开浏览器，以便与对话并排显示。",
  "Scheduled task data requires the native desktop bridge.": "计划任务数据需要原生桌面桥接。",
  "Computer Use controls require the native desktop bridge.": "电脑操作控件需要原生桌面桥接。",
  "Plan data is not exposed by app-server.": "app-server 未提供计划数据。",
  "Side task data requires the native desktop bridge.": "子任务数据需要原生桌面桥接。",
  "Conversation source data is not exposed by app-server.": "app-server 未提供对话来源数据。",
  "Current chat": "当前对话",
  "Terminal disabled for remote access": "远程访问已禁用终端",
  "outside allowed roots": "路径超出允许访问范围",
  "restricted path": "受限制的路径",
  "Allow once": "允许一次",
  "Deny": "拒绝",
  "Allow this conversation": "允许本次对话",
  "Allow similar commands": "允许类似命令",
  "Always allow": "始终允许",
  "Internet access": "互联网访问",
  "Allow Codex to run this command?": "允许 Codex 运行此命令吗？",
  "Allow ChatGPT to run this command?": "允许 ChatGPT 运行此命令吗？",
  "Allow all edits": "允许所有编辑",
  "Write": "写入",
  "Network": "网络",
  "Allow network access": "允许网络访问",
  "File system": "文件系统",
  "Access": "访问",
  "Enter a URL": "请输入网址",
  "Enter a valid URL": "请输入有效的网址",
  "Only http:// and https:// URLs can be embedded": "仅支持嵌入 http:// 和 https:// 网址",
  "URLs with embedded credentials are not supported": "不支持包含用户名/密码的网址",
  "The previous turn already finished. Try sending again.": "上一轮已结束，请重新发送。",
  "MCP status requires the native desktop status surface.": "MCP 状态需要原生桌面端界面。",
  "Slash command menu": "斜杠命令菜单",
  "Mention menu": "引用菜单",
  "Skills menu": "技能菜单",
  "No commands": "没有匹配的命令",
  "Type to search for files": "输入关键词搜索文件",
  "Choose a project to mention files": "请选择项目后再引用文件",
  "Choose project": "选择项目",
  "Select a project to mention files": "选择一个项目以引用文件",
  "Searching files…": "正在搜索文件…",
  "No files or tasks found": "未找到匹配的文件或任务",
  "No files, skills, or tasks found": "未找到匹配的文件、技能或任务",
  "No matching skills": "没有匹配的技能",
  "File": "文件",
  "Folder": "文件夹",
  "Task": "任务",
  "Agent": "子代理",
  "Agents": "子代理",
  "Changed files": "已变更文件",
  "Project files": "项目文件",
  "Plugin": "插件",
  "App": "应用",
  "User": "用户",
  "Repo": "仓库",
  "Remove": "移除",
  "Connected app": "已连接应用",
  "Done": "已完成",
  "Running": "运行中",
  "Choose model": "选择模型",
  "Choose model and reasoning effort": "选择模型与思考强度",
  "Turn plan mode on": "开启规划模式",
  "Turn plan mode off": "关闭规划模式",
  "Plan mode enabled": "已开启规划模式",
  "Plan mode disabled": "已关闭规划模式",
  "Change approval and sandbox mode": "更改审批与沙箱模式",
  "Mention": "引用",
  "Reference files, skills, plugins, or tasks": "引用文件、技能、插件或任务",
  "Attach file": "附加文件",
  "Upload files or images": "上传文件或图片",
  "Start a new conversation": "开始新对话",
  "Browse and insert available skills": "浏览并插入可用技能",
  "Browse installed plugins and apps": "浏览已安装插件和应用",
  "Diff": "变更对比",
  "Open the review diff panel": "打开变更对比面板",
  "Review uncommitted changes in this task": "审查当前未提交的变更",
  "Starting code review…": "正在发起代码审查…",
  "Code review started": "已发起代码审查",
  "Could not start review": "无法发起代码审查",
  "Fork this task into a new chat": "将当前任务分支为新对话",
  "Rename this chat": "重命名当前对话",
  "Archive this chat": "归档当前对话",
  "Goal": "目标",
  "View or set the goal for this task": "查看或设置当前任务目标",
  "Describe your goal, define measurable outcomes for best results": "描述你的目标，尽量写明可衡量的结果",
  "Loading goal…": "正在加载目标…",
  "Could not load goal": "无法加载目标",
  "Enter a goal first": "请先输入目标",
  "Goal updated": "目标已更新",
  "Could not update goal": "无法更新目标",
  "Clear goal": "清除目标",
  "Goal cleared": "目标已清除",
  "Could not clear goal": "无法清除目标",
  "Desktop queue only sends plain text; skill/plan metadata was skipped": "电脑端队列仅传输纯文本，技能或规划模式附加信息未随队列发送",
  "Show keyboard shortcuts": "查看键盘快捷键",
  "Loading skills…": "正在加载技能…",
  "Could not load skills": "无法加载技能",
  "No skills available": "暂无可用技能",
  "Loading plugins…": "正在加载插件…",
  "Could not load plugins": "无法加载插件",
  "No plugins or apps installed": "未安装插件或应用",
  "Not loaded yet": "尚未加载",
  "Enabled": "已启用",
  "Choose project for new tasks": "选择新任务的项目目录",
  "Choose reasoning effort": "选择思考强度",
  "Init": "初始化",
  "Create an AGENTS.md file with instructions for Codex": "创建用于指导 Codex 的 AGENTS.md",
  "Show MCP server status": "查看 MCP 服务器状态",
  "Compact": "压缩上下文",
  "Compact this task's context": "压缩当前任务的上下文",
  "Status": "状态",
  "Show task id, context usage, and rate limits": "查看任务 ID、上下文用量与配额",
  "Compact requires the native desktop command bridge.": "压缩上下文需要原生桌面命令桥接。",
  "Dictation requires the native desktop audio bridge.": "语音听写需要原生桌面音频桥接。",
  "Codex mode": "Codex 模式",
  "Log out?": "确定要退出登录吗？",
  "Copy": "复制",
  "Copied": "已复制",
  "Copy failed": "复制失败",
  "Close": "关闭",
  "Reason": "原因",
  "Edit files": "编辑文件",
  "Allow": "允许",
  "Untitled task": "未命名任务",
  "Scroll to bottom": "回到底部",
  "Task locked in another app": "任务正在其他应用中运行",
  "This task is open in another Codex app or CLI": "此任务正在电脑端 Codex 中打开",
  "Fork it to continue chatting here with the full conversation history.": "可一键分叉并继续发送，保留完整上下文继续对话。",
  "Dismiss": "取消",
  "Fork & send": "分叉并继续发送",
  "Forking…": "正在分叉…",
  "Forked task and sent message": "已分叉任务并继续发送",
  "Queued via Desktop — waiting for reply…": "已加入电脑端队列，等待回复…",
  "Sent via desktop queue — waiting for reply…": "已自动通过电脑端队列发送，正在等待回复…",
  "Queued via Desktop (uses session model)": "已自动加入电脑端队列（沿用原会话模型）",
  "Could not queue message": "加入电脑端队列失败",
  "Fork into new chat": "分支到新聊天",
  "Fork": "分支",
  "Forked into new chat": "已分支到新聊天",
  "Cannot fork an in-progress turn": "当前轮次仍在运行，完成后再分支",
  "Archived chats": "已归档",
  "No archived chats": "暂无已归档对话",
  "Archive": "归档",
  "Unarchive": "取消归档",
  "Thread archived": "已归档对话",
  "Thread unarchived": "已取消归档",
  "Could not archive thread": "归档失败",
  "Could not unarchive thread": "取消归档失败",
  "Open in new tab": "在新标签页中打开",
  "Copy title": "复制标题",
  "Copy link": "复制链接",
  "Copy chat ID": "复制会话 ID",
  "Copy working directory": "复制工作目录",
  "Copied title": "已复制标题",
  "Copied link": "已复制链接",
  "Copied chat ID": "已复制会话 ID",
  "Copied working directory": "已复制工作目录",
  "Mark as unread": "标记为未读",
  "Mark as read": "标记为已读",
  "Marked as unread": "已标记为未读（仅当前浏览器）",
  "Marked as read": "已标记为已读",
  "Move to section": "移至分区",
  "Remove from section": "移出分区",
  "New section…": "新建分区…",
  "Section name": "分区名称",
  "Create & move": "创建并移入",
  "Loading sections…": "正在加载分区…",
  "No sections yet": "暂无分区",
  "Moved to section": "已移至分区",
  "Removed from section": "已移出分区",
  "Could not load sections": "无法加载分区",
  "Could not move thread": "移动失败",
  "Could not create section": "创建分区失败",
  "Unread": "未读",
  "Could not fork task": "分叉任务失败",
  "Switch mode, current mode: Codex": "切换模式，当前模式：Codex",
  "Show all": "显示全部",
  "Approval required": "需要审批",
  "Approval options": "审批选项",
  "Reuse prompt": "重新编辑",
  "Wrap lines": "自动换行",
  "Pinned": "已置顶",
  "Recent": "最近",
  "Pinned chat": "已置顶",
  "Unpinned chat": "已取消置顶",
  "Could not update pin": "更新置顶状态失败",
  "Use Pin to manage the Pinned section": "请使用置顶按钮管理“已置顶”分区",
  "Pin chat": "置顶对话",
  "Unpin chat": "取消置顶",
  "Pin chat “{title}”": "置顶对话“{title}”",
  "Unpin chat “{title}”": "取消置顶对话“{title}”",
  "More actions for “{title}”": "更多操作：“{title}”",
  "Attachment": "附件",
  "Remove attachment": "移除附件",
  "Close settings": "关闭设置",
  "Copy chat as Markdown": "复制会话为 Markdown",
  "Copied chat as Markdown": "已复制会话 Markdown",
  "No messages to copy": "暂无可复制的对话内容",
  "Turn navigation": "轮次导航",
  "Today": "今天",
  "Yesterday": "昨天",
  "Chat": "对话",
  "Trace": "轨迹",
  "Conversation view": "会话视图",
  "Cache hit": "缓存命中",
  "All": "全部",
  "Commands": "命令",
  "Tools": "工具",
  "Reasoning filter": "思考",
  "No trace steps yet": "暂无执行轨迹",
  "No matching steps": "没有匹配的步骤",
  "Show output": "查看输出",
  "Exit code": "退出码",
  "Context automatically compacted": "上下文已自动压缩",
  "Turn failed": "本轮执行失败",
  "Interrupted": "已中断",
  "Connection interrupted. Check chat before resending.": "连接曾中断，重发前请先确认消息是否已发出。",
  "Connection lost — reload to reconnect": "连接已断开，请刷新页面重新连接",
  "You are offline": "当前处于离线状态",
  "Back online": "网络已恢复",
  "running": "运行中",
  "completed": "已完成",
  "errored": "已出错",
  "interrupted": "已中断",
  "pendingInit": "初始化中",
  "Reconnect": "重新连接",
  "Allow ChatGPT to use additional permissions?": "允许 ChatGPT 使用额外权限吗？",
  "Generating image": "正在生成图片",
  "Image generation failed": "图片生成失败",
  "No active task": "没有活动任务",
  "Loaded. If the page is blank, open it in a new tab.": "已加载。如果页面为空白，请在新标签页中打开。",
  "Page could not be loaded": "页面无法加载",
  "Page may have blocked embedding": "该页面可能禁止嵌入显示",
  "Invalid address": "无效地址",
  "Review patch failed": "应用审阅补丁失败",
  "Could not load side task": "无法加载子任务",
  "No branch": "无分支",
  "Cannot browse folder": "无法浏览文件夹",
  "Cannot load account": "无法加载账户信息",
  "File search unavailable": "文件搜索不可用",
  "Codex error": "Codex 错误",
  "Plus plan": "Plus 套餐",
  "Amazon Bedrock": "Amazon Bedrock",
  "Changed file": "已更改的文件",
  "Could not connect to Codex": "无法连接到 Codex",
  "Working directory unavailable": "工作目录不可用",
  "Invalid image source": "无效的图片地址",
  "Send cancelled": "发送已取消",
  "Please wait for the current request to finish.": "请等待当前请求完成。",
  "Calling tool": "正在调用工具",
  "Called tool": "已调用工具",
  "Rename": "重命名",
  "Rename chat": "重命名对话",
  "Chat title": "对话标题",
  "Save": "保存",
  "More actions": "更多操作",
  "Chat actions": "对话操作",
  "Renamed chat": "已重命名对话",
  "Could not rename chat": "重命名对话失败",
  "MCP servers": "MCP 服务器",
  "No MCP servers configured": "未配置 MCP 服务器",
  "Loading MCP status…": "正在加载 MCP 状态…",
  "Could not load MCP status": "无法加载 MCP 状态",
  "Compact context": "压缩上下文",
  "Compacting context…": "正在压缩上下文…",
  "Context compaction started": "已开始压缩上下文",
  "Could not compact context": "无法压缩上下文",
  "Task ID": "任务 ID",
  "Context": "上下文",
  "Tokens": "Token 用量",
  "Rate limits": "配额",
  "Unavailable": "不可用",
  "Connected": "已连接",
  "Not started": "未启动",
  "Starting": "启动中",
  "Authentication required": "需要认证",
  "Cancelled": "已取消",
  "Disabled": "已禁用",
  "Submit": "提交",
  "Other": "其他",
  "Enter your answer…": "请输入回答…",
  "Decline": "拒绝",
  "Open link": "打开链接",
  "Input required": "需要输入",
  "Voice input": "语音输入",
  "Stop listening": "停止听写",
  "Listening…": "正在听写…",
  "Voice input is not supported in this browser": "当前浏览器不支持语音输入",
  "Voice input error": "语音输入出错",
  "Searching chats…": "正在搜索对话内容…",
  "No messages matched": "未找到匹配的对话内容",
  "Matched in message": "命中消息内容",
  "Loading…": "加载中…",
  "Could not search chats": "搜索对话失败",
  "Saved locally only": "仅在本地保存名称",
  "Invalid or unsafe URL": "无效或不安全的链接",
  "Select an option": "请选择",
  "Start a conversation first": "请先打开一个对话",
  "Retry sent": "已重新发送",
  "Could not find prompt to retry": "找不到可重试的提问",
  "Open thread": "打开会话",
  "Unknown": "未知",
  "Unsupported": "不支持",
  "Not logged in": "未登录",
  "Bearer token": "令牌认证",
  "OAuth": "OAuth",
});

const ACTIVITY_CLAUSE_ZH = {
  "edited a file": "已编辑 1 个文件",
  "edited files": "已编辑文件",
  "read files": "已读取文件",
  "ran a command": "已运行命令",
  "ran commands": "已运行多个命令",
  "searched the web": "已搜索网页",
  "viewed images": "已查看图片",
};

const ZH_CN_PATTERNS = [
  [/^(?:Edited a file|Edited files|Read files|Ran a command|Ran commands|Searched the web|Viewed images)(?:, (?:edited a file|edited files|read files|ran a command|ran commands|searched the web|viewed images))*(?: and (?:edited a file|edited files|read files|ran a command|ran commands|searched the web|viewed images))$/, match => match[0].split(/, | and /).map(part => ACTIVITY_CLAUSE_ZH[part.toLowerCase()] || part).join("、")],
  [/^Allow ChatGPT to edit the following files?\?$/, () => "允许 ChatGPT 编辑以下文件吗？"],
  [/^Allow ChatGPT to view and edit the contents of (.+)\?$/, match => `允许 ChatGPT 查看并编辑 ${match[1]} 的内容吗？`],
  [/^Allow ChatGPT to connect to (.+)\?$/, match => `允许 ChatGPT 连接到 ${match[1] === "the internet" ? "互联网" : match[1]} 吗？`],
  [/^(.+) isn't on the current network allowlist\.?$/, match => `${match[1]} 不在当前网络允许列表中`],
  [/^View image: (.+)$/, match => `查看图片：${match[1]}`],
  [/^Preview (.+)$/, match => `预览 ${match[1]}`],
  [/^Download (.+)$/, match => `下载 ${match[1]}`],
  [/^Open (.+):(\d+)$/, match => `打开 ${match[1]}:${match[2]}`],
  [/^Always allow (.+)$/, match => `始终允许 ${match[1]}`],
  [/^(\d+) changed files?$/, match => `${match[1]} 个文件已更改`],
  [/^Review (\d+) changed files?$/, match => `审阅 ${match[1]} 个已更改文件`],
  [/^Load earlier messages \((\d+)\)$/, match => `加载更早的消息（${match[1]}）`],
  [/^Show (\d+) more$/, match => `显示更多（还有 ${match[1]} 条）`],
  [/^Show all \((\d+)\)$/, match => `全部 ${match[1]} 条`],
  [/^(\d+) chats?$/, match => `${match[1]} 个对话`],
  [/^Worked for (.+)$/, match => `处理耗时 ${match[1]}`],
  [/^Reasoning: (.+)$/, match => `思考强度：${translate(match[1], "zh-CN")}`],
  [/^Model: (.+)$/, match => `模型：${match[1]}`],
  [/^Model rerouted: (.+) → (.+)$/, match => `模型已自动路由：${match[1]} → ${match[2]}`],
  [/^Context usage: (\d+)%$/, match => `上下文用量：${match[1]}%`],
  [/^(\d+)% full$/, match => `已使用 ${match[1]}%`],
  [/^(\d+)% used \((\d+)% left\)$/, match => `已使用 ${match[1]}%（剩余 ${match[2]}%）`],
  [/^(\d+)k \/ (\d+)k tokens used$/, match => `已使用 ${match[1]}k / ${match[2]}k 令牌`],
  [/^(\d+) images$/, match => `${match[1]} 张图片`],
  [/^(\d+) side tasks?$/, match => `${match[1]} 个子任务`],
  [/^(\d+) tools?$/, match => `${match[1]} 个工具`],
  [/^Remaining (.+)$/, match => `剩余 ${match[1]}`],
  [/^Ran (?!into\b)(.+)$/s, match => `已运行 ${match[1]}`],
  [/^Stopped (.+)$/s, match => `已停止 ${match[1]}`],
  [/^Exit code (-?\d+)$/, match => `退出码 ${match[1]}`],
  [/^What can I help with in (.+)\?$/, match => `我能为 ${match[1]} 做些什么？`],
  [/^Remove (.+)$/, match => `移除 ${match[1]}`],
];

export function resolveLocale(preference = "system", languages = []) {
  if (preference === "zh-CN") return "zh-CN";
  if (preference === "en") return "en";
  const values = Array.isArray(languages) ? languages : [languages];
  return values.some(value => /^zh(?:-|$)/i.test(String(value || ""))) ? "zh-CN" : "en";
}

function interpolate(template, values = {}) {
  return String(template).replace(/\{([a-zA-Z0-9_]+)\}/g, (match, key) => key in values ? String(values[key]) : match);
}

export function translate(message, locale = "en", values = {}) {
  const source = interpolate(message, values);
  if (locale !== "zh-CN") return source;
  const direct = ZH_CN[message] || ZH_CN[source];
  if (direct) return interpolate(direct, values);
  for (const [pattern, replacement] of ZH_CN_PATTERNS) {
    const match = source.match(pattern);
    if (match) return replacement(match);
  }
  return source;
}

function safeLocalStorage() {
  try { return globalThis.localStorage; } catch { return null; }
}

export function createI18n({ storage, languages = globalThis.navigator?.languages || [] } = {}) {
  const store = storage === undefined ? safeLocalStorage() : storage;
  let preference = "system";
  try { preference = store?.getItem?.(LOCALE_STORAGE_KEY) || "system"; } catch {}
  if (!LOCALE_PREFERENCES.includes(preference)) preference = "system";
  let locale = resolveLocale(preference, languages);
  const listeners = new Set();
  const api = {
    get preference() { return preference; },
    get locale() { return locale; },
    t(message, values) { return translate(message, locale, values); },
    setPreference(next) {
      if (!LOCALE_PREFERENCES.includes(next)) return false;
      preference = next;
      locale = resolveLocale(preference, languages);
      try { store?.setItem?.(LOCALE_STORAGE_KEY, preference); } catch {}
      for (const listener of listeners) listener(locale, preference);
      return true;
    },
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
  };
  return api;
}

const DOM_I18N_EXCLUDE = [
  "[data-i18n-ignore]",
  "[contenteditable='true']",
  ".message-text",
  ".activity-detail",
  ".activity-output",
  ".approval-reason p",
  ".approval-subtitle",
  ".autocomplete-title",
  ".autocomplete-description",
  ".composer-context-chip > span",
  ".review-hunks",
  ".side-task-copy small",
  ".terminal-host",
  ".thread-item",
  ".user-message",
  ".thread-name",
  ".review-file-name",
  ".turn-edited-files-path",
  ".thread-section-badge",
  ".action-sheet-section-name",
  ".change-path",
  ".folder-item",
  ".sidebar-project-name",
  ".model-option",
  ".model-group-label",
  "code",
  "pre",
  "#accountName",
  "#accountMenuName",
  "#accountMenuSubtitle",
  "#browserNoticeDescription",
  "#browserUrl",
  "#composerProjectLabel",
  "#filePreviewPath",
  "#filePreviewTitle",
  "#folderPathInput",
  "#folderSelection",
  "#imageViewerPath",
  "#modelLabel",
  "#projectName",
  "#projectPath",
  "#settingsAccountName",
  "#settingsAccountMeta",
  "#settingsProjectValue",
  "#summaryWorkspace",
  "#threadPath",
  "#threadTitle",
].join(",");

const TRANSLATED_ATTRIBUTES = ["aria-label", "placeholder", "title"];

function translateTextValue(value, i18n) {
  const source = String(value || "");
  const trimmed = source.trim();
  if (!trimmed) return source;
  const translated = i18n.t(trimmed);
  return translated === trimmed ? source : source.replace(trimmed, translated);
}

function isExcluded(node) {
  const element = node?.nodeType === 1 ? node : node?.parentElement;
  if (element?.closest?.("[data-i18n-ui]")) return false;
  return Boolean(element?.closest?.(DOM_I18N_EXCLUDE));
}

export function createDomI18n(i18n, { root = globalThis.document } = {}) {
  if (!i18n || !root?.createTreeWalker) return { refresh() {}, disconnect() {} };

  const view = root.defaultView || root.ownerDocument?.defaultView || globalThis;
  const NodeFilterApi = view.NodeFilter || globalThis.NodeFilter;
  const MutationObserverApi = view.MutationObserver || globalThis.MutationObserver;
  const textState = new WeakMap();
  const attributeState = new WeakMap();

  function translateTextNode(node) {
    if (isExcluded(node)) return;
    const current = node.nodeValue || "";
    let state = textState.get(node);
    if (!state) {
      state = { source: current, last: current };
      textState.set(node, state);
    } else if (current !== state.last) {
      state.source = current;
    }
    const next = translateTextValue(state.source, i18n);
    state.last = next;
    if (current !== next) node.nodeValue = next;
  }

  function translateElementAttributes(element) {
    if (isExcluded(element)) return;
    let states = attributeState.get(element);
    if (!states) {
      states = new Map();
      attributeState.set(element, states);
    }
    for (const name of TRANSLATED_ATTRIBUTES) {
      if (!element.hasAttribute?.(name)) continue;
      const current = element.getAttribute(name) || "";
      let state = states.get(name);
      if (!state) {
        state = { source: current, last: current };
        states.set(name, state);
      } else if (current !== state.last) {
        state.source = current;
      }
      const next = translateTextValue(state.source, i18n);
      state.last = next;
      if (current !== next) element.setAttribute(name, next);
    }
  }

  function translateSubtree(node) {
    if (!node) return;
    if (isExcluded(node)) {
      if (node.nodeType === 1 && node.firstElementChild && node.querySelectorAll) {
        const isStreamedNonPre = node.tagName !== "PRE" && !node.classList?.contains?.("code-block") && !node.classList?.contains?.("message-text") && Boolean(node.closest?.(".message-text"));
        if (!isStreamedNonPre) {
          for (const island of node.querySelectorAll("[data-i18n-ui]")) translateSubtree(island);
        }
      }
      return;
    }
    if (node.nodeType === 3) {
      translateTextNode(node);
      return;
    }
    if (node.nodeType === 1) translateElementAttributes(node);
    const walker = root.createTreeWalker(node, NodeFilterApi.SHOW_ELEMENT | NodeFilterApi.SHOW_TEXT);
    while (walker.nextNode()) {
      const current = walker.currentNode;
      if (current.nodeType === 3) translateTextNode(current);
      else translateElementAttributes(current);
    }
  }

  function refresh() {
    const documentElement = root.documentElement || root.ownerDocument?.documentElement;
    if (documentElement) documentElement.lang = i18n.locale;
    translateSubtree(root.documentElement || root);
  }

  const observer = MutationObserverApi ? new MutationObserverApi(records => {
    for (const record of records) {
      if (record.type === "characterData") {
        if (!isExcluded(record.target)) translateTextNode(record.target);
      } else if (record.type === "attributes") {
        if (!isExcluded(record.target)) translateElementAttributes(record.target);
      } else {
        for (const node of record.addedNodes) translateSubtree(node);
      }
    }
  }) : null;
  observer?.observe(root.documentElement || root, {
    attributes: true,
    attributeFilter: TRANSLATED_ATTRIBUTES,
    characterData: true,
    childList: true,
    subtree: true,
  });
  const unsubscribe = i18n.subscribe(refresh);
  refresh();

  return {
    refresh,
    disconnect() {
      observer?.disconnect();
      unsubscribe();
    },
  };
}

export { ZH_CN as zhCNMessages };
