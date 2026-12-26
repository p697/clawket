# Clawket 4.0 上架准备

这份文案供体验后复核。未填写发布时间，未加入已发布历史，未上传。候选版本的开关、账号和审核环境还需要逐项确认。

## 提审前

- [手机验收](phone-acceptance.md)记录了升级的检查口径。两端都需要从 3.2.x 的数据开始。真实的购买恢复、键盘、通知、强制关闭和弱网恢复在专用测试设备上走查。
- 只在测试环境试配对、移除和重连。保留旧码和原有连接。确认 OpenClaw 和 Hermes 后台都能独立恢复，且不会让仅有一个项目权限的设备看到其他项目。
- 核对商店截图和实际页面。给审核人员的连接应指向独立、可重置的测试电脑，使用虚构内容。在空白设备从头验证配对、回复和审批，再提供审核说明。短时配对码不能充当长期有效的附件。仅 QA 可用的本地示例不作为商店审核入口。
- 按实际构建清点诊断、语音、通知、订阅和中转涉及的数据。消息内容使用应用内加密，邀请及身份保存在设备端。由负责人结合最终构建确认隐私披露和加密声明。这里不预选商店问卷答案。
- 复核 [iOS 提交清单](../../apps/mobile/docs/ios-app-store-release.md)。正式部署、分发构建、上传和提审各自单独确认。

## 给审核人员的操作说明草稿

Use the dedicated review computer provided with the submission. Open Clawket and scan the code shown on the review computer. In the inbox, open a conversation that is waiting for your reply. Send a short message and wait for the response. Open the sample approval request, review the action, and choose whether to allow it once. To switch to the previous interface, open “Computers and accounts” and select “Use the old interface”.

## 更新说明草稿

菜单名沿用各语言的页面文字。发布前按 HT-WORDS-1225 复核译文，同时确认升级验收通过。

| 语言 | 更新说明 |
| --- | --- |
| en | See requests from your agents in one place. Reply to a question or review an action without leaving the conversation. Your existing connections still work. To switch back, choose “Computers and accounts” → “Use the old interface”. |
| zh-Hans | 打开 Clawket，就能看到哪些助手在等你。直接在对话里回复问题，或确认下一步操作。原来的连接可以继续用。想换回熟悉的界面，点 「电脑和账号」→「用回旧版界面」。 |
| zh-Hant | 打開 Clawket，就知道哪些助理在等你。直接在對話裡回覆問題，或確認下一步操作。原本的連線可以繼續用。想換回熟悉的介面，點選 「電腦和帳號」→「用回舊版介面」。 |
| ja | 返事を待っているアシスタントが一覧でわかります。質問への回答も操作の承認も、会話の中でできます。これまでの接続は引き続き使えます。以前の画面に戻すには 「パソコンとアカウント」→「以前の画面を使う」 を選んでください。 |
| ko | 답변을 기다리는 에이전트를 한눈에 확인하세요. 대화 안에서 질문에 답하거나 작업을 승인할 수 있어요. 기존 연결도 그대로 사용할 수 있어요. 이전 화면으로 돌아가려면 “컴퓨터와 계정” → “이전 화면 사용”을 선택하세요. |
| de | Du siehst auf einen Blick, welche Assistenten auf dich warten. Beantworte Fragen und bestätige Aktionen direkt im Chat. Deine bisherigen Verbindungen bleiben erhalten. Wähle “Computer und Konten” → “Alte Oberfläche benutzen”, um zurückzuwechseln. |
| fr | Repérez les assistants qui attendent votre réponse. Répondez aux questions et validez les actions directement dans la conversation. Vos connexions actuelles restent disponibles. Pour revenir en arrière, choisissez “Ordinateurs et comptes” → “Utiliser l’ancienne interface”. |
| es | Ve qué asistentes esperan tu respuesta. Contesta preguntas y aprueba acciones sin salir del chat. Tus conexiones siguen disponibles. Para volver a la vista anterior, elige “Ordenadores y cuentas” → “Usar la interfaz antigua”. |
| es-419 | Mira qué asistentes esperan tu respuesta. Responde preguntas y aprueba acciones desde el chat. Puedes seguir usando tus conexiones. Para volver a la vista anterior, selecciona “Computadoras y cuentas” → “Usar la interfaz antigua”. |
| it | Vedi subito quali assistenti aspettano una risposta. Rispondi alle domande e approva le azioni direttamente in chat. Le connessioni esistenti restano disponibili. Per tornare indietro, scegli “Computer e account” → “Usa la vecchia interfaccia”. |
| pt-BR | Veja quais assistentes estão esperando por você. Responda a perguntas e aprove ações na própria conversa. Suas conexões continuam disponíveis. Para voltar à tela anterior, escolha “Computadores e contas” → “Usar a interface antiga”. |
| pt-PT | Veja que assistentes aguardam uma resposta. Responda a perguntas e aprove ações na própria conversa. Pode continuar a usar as ligações existentes. Para voltar à vista anterior, escolha “Computadores e contas” → “Usar a interface antiga”. |
| ru | Сразу видно, какие ассистенты ждут ответа. Отвечайте на вопросы и подтверждайте действия прямо в чате. Прежние подключения сохранятся. Чтобы вернуться к привычному виду, выберите “Компьютеры и аккаунты” → “Использовать старый интерфейс”. |
| uk | Одразу видно, які помічники чекають на відповідь. Відповідайте на запитання та підтверджуйте дії просто в чаті. Наявні підключення збережуться. Щоб повернутися до звичного вигляду, виберіть “Комп’ютери й облікові записи” → “Використовувати старий інтерфейс”. |
| tr | Hangi asistanların yanıt beklediğini tek bakışta görün. Soruları doğrudan sohbette yanıtlayın ve işlemleri onaylayın. Mevcut bağlantılarınızı kullanmaya devam edebilirsiniz. Eski görünüme dönmek için “Bilgisayarlar ve hesaplar” → “Eski arayüzü kullan” yolunu izleyin. |
| vi | Xem ngay trợ lý nào đang chờ bạn. Trả lời câu hỏi và phê duyệt thao tác ngay trong cuộc trò chuyện. Bạn vẫn có thể dùng các kết nối hiện tại. Để quay lại giao diện cũ, hãy chọn “Máy tính và tài khoản” → “Dùng giao diện cũ”. |
| th | ดูได้ทันทีว่าผู้ช่วยคนไหนกำลังรอคุณ ตอบคำถามและอนุมัติการทำงานได้ในแชต ใช้การเชื่อมต่อเดิมต่อได้ หากต้องการกลับไปใช้หน้าจอเดิม ให้เลือก “คอมพิวเตอร์และบัญชี” → “ใช้หน้าตาแบบเดิม” |
| hi | एक नज़र में देखें कि कौन से सहायक आपके जवाब का इंतज़ार कर रहे हैं। चैट में ही सवालों के जवाब दें और कार्रवाइयों की मंज़ूरी दें। आपके पुराने कनेक्शन बने रहेंगे। पुराने इंटरफ़ेस पर लौटने के लिए “कंप्यूटर और खाते” → “पुराना इंटरफ़ेस इस्तेमाल करें” चुनें। |
| ar | اعرف أيّ المساعدين ينتظر ردّك. أجب عن الأسئلة ووافق على الإجراءات داخل المحادثة. يمكنك متابعة استخدام اتصالاتك الحالية. للرجوع إلى الواجهة السابقة، اختر «أجهزة الكمبيوتر والحسابات» ثم «استخدام الواجهة القديمة». |
