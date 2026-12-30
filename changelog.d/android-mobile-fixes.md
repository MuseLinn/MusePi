---
category: 修复
---

- **[移动端] 预测性返回复位**：完成返回手势后，面板预览位移会清除，不再停在缩放状态。
  - EN: Predictive back resets: finishing the back gesture clears the sheet preview transform instead of leaving it scaled.
- **[移动端] 键盘高度校正**：软键盘完全弹出或收起后会再次写入 inset，并采用系统 IME 高度，避免输入框被挡住。
  - EN: Keyboard inset correction: the composer inset updates again after the IME finishes showing or hiding, including the system IME height.
- **[移动端] 多图分享**：从图库一次分享多张图片可以进入输入框附件。
  - EN: Multi-image share: sharing several gallery images at once attaches them in the composer.
