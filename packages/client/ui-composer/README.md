# `@musepi/client-ui-composer`

Composer slot contracts: the whole input card (`conversation.composer.bar`) and the positions around it (`conversation.input.*`, `conversation.composer.dock`). `src/client/contract/slots.ts` names the slots; the desktop host mounts contributions and Cordis contributions arrive by slot id. Split out of `client-ui-conversation` (which keeps hero, chat-node and session-info slots) at dsh package granularity.
