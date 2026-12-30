---
category: 修复
---

- **语音听写快捷键、朗读分段与本地代理更新修复**：修复听写空格捕获竞态并支持纯修饰键快捷键、改键期间暂停监听、中日韩字数触发自动提交并还原输入框焦点，以及设置变更后重置提交触发器；改进流式朗读的分号停顿与代码块边界、补齐 Kokoro 中文离线模型依赖数据文件；修复本地代理并发更新锁竞争、配对撤销持久化、历史会话模型/思考档位读取与 GitLab 抓取异步等待。
  - EN: Dictation shortcut, streaming TTS, and daemon runtime fixes: fixed dictation Space capture races, added modifier-only shortcut support, paused hooks during rebind, counted CJK words for release submit triggers with composer focus return, and reset submitTrigger on settings change; improved streaming TTS semicolon pauses and code-fence boundaries while shipping required Kokoro Chinese espeak-ng data; fixed concurrent local-agent updater locks, pairing revocation persistence, historical session model/thinking inspection, and GitLab scraper async handling.
