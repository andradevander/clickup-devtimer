# Timers por tarefa (várias janelas, tarefas diferentes) — Design

Data: 2026-12-05 · Status: rascunho para aprovação

## 1. Intenção

Hoje todas as janelas do VS Code compartilham **um único timer**. Iniciar uma tarefa em qualquer janela troca o timer de todas (`src/controller.ts` `startOrSwitch`).

O dev quer tocar frentes em paralelo, tipicamente com agentes de IA: o Claude trabalha na tarefa A numa janela enquanto ele trabalha na tarefa B em outra. Cada tarefa deve receber o tempo em que **as janelas dela** tiveram atividade, incluindo as alterações de arquivo feitas por agentes (`countFileChangesAsActivity`, já entregue).

## 2. Objetivos, não-objetivos e anti-objetivos

**Objetivos**

- **Uma sessão por tarefa**, identificada pelo ID da tarefa no ClickUp. Pode haver várias sessões ao mesmo tempo.
- Cada janela está associada a **no máximo uma tarefa** ("tarefa da janela").
- Duas janelas na mesma tarefa alimentam a **mesma** sessão. O tempo é contado uma vez, pela atividade de qualquer uma delas, como hoje.
- Janelas em tarefas diferentes têm contagem **independente**. A mesma hora real pode ir para A e para B; isso é esperado e foi escolhido pelo usuário.
- A inatividade é medida **por sessão**, a partir da atividade das janelas daquela tarefa.
- Recarregar uma janela mantém a tarefa dela.

**Não-objetivos**

- Dividir ou ratear o tempo entre tarefas simultâneas.
- Oferecer o comportamento antigo (um timer para todas as janelas) como configuração. Hoje isso não é uma configuração, é só o comportamento da extensão; decidido: não será criada.
- Sincronizar sessões entre máquinas.

**Anti-objetivos (seria falha mesmo funcionando)**

- Perder tempo já contado de qualquer sessão na migração ou num crash.
- Sessões esquecidas acumulando tempo: uma sessão sem janela ativa **tem** que pausar por inatividade, cortada na última atividade.
- Duplicar envio ao ClickUp. A fila e a proteção por `sessionId` continuam valendo para cada sessão.
- Atrapalhar quem usa uma janela só: dentro da mesma janela, o comportamento tem que ser idêntico ao de hoje. A única diferença aceita é a da decisão 6 (janela nova não entra sozinha).

## 3. Restrições do projeto

- `src/core/` continua puro (sem `vscode`) e testado com Vitest. A lógica nova de várias sessões fica lá ou no `StateManager`, com testes unitários.
- O armazenamento é um diretório compartilhado por **todas as janelas de todos os editores** baseados no VS Code (`WindowCoordinator`). As gravações são atômicas, com read-modify-write.
- Uma única janela dona (`lock.json`) executa o trabalho de fundo. Isso continua.
- Strings visíveis passam por `vscode.l10n.t` / `package.nls*.json` (en e pt-br).
- `spec.md` é a referência de comportamento e deve ser atualizado (seções 2.2-C/E, 3.x, 5).

## 4. Abordagens consideradas

|       | Abordagem                                                                                                                    | Trade-off                                                                                                                                                           | Decisão                    |
| ----- | ---------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------- |
| **A** | Várias sessões no mesmo `state.json` (`sessions` indexado por task ID), uma janela dona roda inatividade e autosave de todas | Reaproveita gravação atômica, lock, recuperação e testes. Precisa migrar o schema. Todas as janelas gravam no mesmo arquivo, o que já acontece hoje.                | **Escolhida pelo usuário** |
| B     | Um arquivo por tarefa (`sessions/<taskId>.json`)                                                                             | Sem disputa de arquivo entre tarefas, mas listar, limpar, recuperar e validar N arquivos dá mais trabalho, e o ganho é baixo com gravação de atividade a cada ~5 s. | Descartada                 |
| C     | Cada janela cuida das próprias sessões, sem dona                                                                             | Trabalho em dobro quando duas janelas estão na mesma tarefa, e sessões órfãs ficam sem ninguém para pausá-las.                                                      | Descartada                 |

A identidade por **ID da tarefa** (e não por janela ou pasta) foi proposta pelo usuário: o ID da janela é aleatório e muda a cada reload, e a mesma tarefa em duas janelas deve somar numa sessão só.

## 5. Decisões do usuário

1. Sessão identificada pelo **ID da tarefa**. Mesma tarefa em janelas diferentes = mesma sessão.
2. Contagem **independente** entre tarefas diferentes, sem ratear.
3. **Trocar de tarefa** numa janela: se nenhuma outra janela estiver na tarefa antiga, ela é **finalizada como hoje** (pergunta a descrição e vai para a fila). Se outra janela ainda estiver nela, a sessão continua rodando.
4. **Não** haverá configuração para o comportamento antigo (um timer compartilhado). Uma janela sem tarefa oferece **entrar** num timer que já está rodando.
5. Fechar uma janela não exige regra nova: a sessão para de receber atividade e pausa sozinha por inatividade.
6. Uma janela sem tarefa **nunca entra sozinha** num timer existente, nem quando só existe uma sessão. Ela mostra "Entrar num timer (N)" e o usuário escolhe. Abrir outra pasta enquanto A roda **não** credita a atividade dessa pasta em A.

## 6. Desenho

### 6.1 Estado (`state.json`, schema v2)

```ts
interface PersistedStateV2 {
  schemaVersion: 2;
  sessions: Record<string /* task.id */, Session>;
  recentTasks: TaskRef[];
  ignoredBranches: string[];
  dailyTotals: Record<string, number>;
}
```

- `Session` ganha um campo opcional `recoveredAt?: number`, gravado por `recover()` quando fecha um segmento deixado aberto por crash. Ele é apagado ao retomar, finalizar ou descartar. A chave do mapa é `session.task.id`. _(Decisão de desenho: sem um marcador gravado, só a primeira janela a reabrir saberia que houve crash.)_
- **Migração v1 → v2** na leitura (`validation.ts` / `StateManager`): `session: null` vira `sessions: {}`, e `session: S` vira `sessions: { [S.task.id]: S }`. A gravação é sempre v2.
- Operações do `StateManager` passam a receber o `taskId` alvo: `start(task)`, `pause(taskId)`, `resume(taskId)`, `finish(taskId, …)`, `discard(taskId)`. `start` de uma tarefa que já tem sessão não falha: retorna a existente e a retoma se estiver pausada. `SessionActiveError` deixa de existir.
- `switchTask` vira uma composição no controller: finalizar a antiga só se for órfã (decisão 3) e depois iniciar ou entrar na nova.
- `tick(activityByTask, threshold)` e `autosave(activityByTask)` iteram por todas as sessões e retornam eventos com o `taskId`.
- `recover()` trata todas as sessões com segmento aberto quando não há dona viva (mesma regra de hoje): fecha o segmento, deixa a sessão em `pausedManual` e grava `recoveredAt`. Sessões recuperadas **não** retomam sozinhas com atividade (são `pausedManual`, não `pausedIdle`).
- Na ativação, cada janela olha a sessão da **sua** tarefa. Se ela tem `recoveredAt`, a janela aplica a regra de hoje: se o intervalo entre `pausedAt` e agora for menor ou igual a `inactivityThresholdMs`, retoma em silêncio; senão, faz a pergunta de recuperação (Enviar / Continuar contando / Descartar). Sessões recuperadas sem janela ficam na lista "Outros timers" com o rótulo "interrompida".

### 6.2 Tarefa da janela

- Cada janela guarda a própria tarefa em `context.workspaceState` (chave `clickupDevTimer.windowTask` = task ID). Isso sobrevive a reload e é por workspace.
- Uma janela sem pasta aberta também tem `workspaceState` (escopo de janela vazia). Se não persistir, a janela começa sem tarefa (aceitável).
- **Ponteiro inválido:** se a tarefa da janela não tem mais sessão (finalizada ou descartada em outra janela), a janela volta para "sem tarefa" no próximo render ou refresh.
- **Não** existe "sessão atual global". O status bar, o menu, o tooltip e os comandos (pausar, retomar, finalizar, abrir no navegador, descartar) agem sobre a **tarefa da janela**.

### 6.3 Atividade por tarefa (`activity.json`, schema v2)

```ts
interface ActivityFileV2 {
  schemaVersion: 2;
  windows: Record<string /* windowId */, { at: number; taskId: string | null; seenAt: number }>;
}
```

- `seenAt` é um **heartbeat da janela**, renovado a cada tick do coordinator (5 s), independente de atividade. Ele diz que a janela está aberta; `at` diz quando houve atividade.

- `WindowCoordinator.reportActivity(at)` grava também a tarefa atual da janela. O coordinator recebe um getter `() => taskId | null`.
- Ao **trocar a tarefa da janela**, a entrada é regravada na hora (sem throttle), para a atividade não ser creditada à tarefa antiga.
- `latestActivity()` vira `activityByTask(): Map<taskId, number>`, com o máximo por tarefa entre as janelas vivas, mais a pendente local.
- Entradas v1 (número puro) são lidas como `{ at, taskId: null }`. Atividade sem tarefa não alimenta nenhuma sessão.
- O watcher de arquivos (`ActivityWatcher`) não muda: ele reporta atividade da janela, que é creditada à tarefa da janela.

### 6.4 Janela dona e trabalho de fundo

- Continua uma dona só. Em `backgroundWork`, ela chama `tick(activityByTask)` para todas as sessões, `autosave`, a fila e o resumo semanal.
- **Mensagens de idle pausado/retomado** (`setStatusBarMessage`) aparecem nas janelas daquela tarefa, não só na dona. Cada janela compara o status da própria sessão entre refreshes e mostra a mensagem localmente.
- **Avisos por sessão** (virada de dia, pausa longa, sessão longa, "ainda em pausa?"): cada janela verifica e avisa **só sobre a tarefa dela**. Sessões órfãs (sem nenhuma janela) não geram aviso. Elas aparecem na lista de timers em andamento (6.5). O controle `this.warnings` passa a ser por `taskId`.

### 6.5 UI

**Status bar (por janela):** mostra a tarefa da janela, como hoje. Quando existem **outras** sessões, acrescenta um contador discreto:

```
$(clock) 00:42:10 DEV-123 Login fix  ·  +2
```

O tooltip lista as outras sessões (nome, tempo, status). Sem tarefa na janela e com sessões rodando:

```
$(play) Entrar num timer (2)
```

Clicar abre o seletor.

**Seletor de tarefa:** no topo, uma seção **"Timers em andamento"** com as sessões existentes (tempo e status). Escolher uma delas faz a janela **entrar** nela, sem pergunta. Depois vêm as tarefas recentes e a lista do ClickUp, como hoje.

**Menu de controle:** novo item **"Outros timers…"** quando existem outras sessões. Para cada uma: _Entrar nesta janela_, _Finalizar_, _Descartar_. Finalizar uma sessão de outra janela pede a descrição normalmente.

**Total de hoje (tooltip):** soma o finalizado de hoje mais todas as sessões em andamento. Pode passar do tempo real quando há tarefas em paralelo, o que é coerente com a contagem independente.

### 6.6 Fluxos

| Situação                                             | Resultado                                                                                                                                                           |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Janela sem tarefa escolhe A, sem sessão A            | Cria a sessão A, e a janela passa a estar em A                                                                                                                      |
| Janela sem tarefa escolhe A, com sessão A existente  | Entra em A (retoma se pausada)                                                                                                                                      |
| Janela em A escolhe B, outra janela viva também em A | A continua, e a janela entra em B (cria ou entra)                                                                                                                   |
| Janela em A escolhe B, nenhuma outra janela em A     | Finaliza A (descrição e fila), depois entra em B                                                                                                                    |
| Pausar, retomar ou finalizar em qualquer janela de A | Afeta a sessão A para todas as janelas nela                                                                                                                         |
| Fechar a janela de A, sem outra em A                 | A pausa por inatividade, cortada na última atividade                                                                                                                |
| Reabrir o workspace que estava em A                  | A janela volta para A. Se A está pausada por inatividade, retoma automaticamente com atividade, como hoje                                                           |
| Detecção de branch sugere a tarefa C                 | Mesmo fluxo de "escolher C" nesta janela                                                                                                                            |
| Crash de todas as janelas                            | `recover()` fecha os segmentos abertos de todas as sessões. Cada janela, ao reabrir, faz a pergunta de recuperação da **sua** tarefa. Órfãs ficam pausadas na lista |

"Outra janela viva em A" = existe entrada em `activity.json` de outro `windowId` com `taskId === A` e `seenAt` nos últimos 30 s (o mesmo `staleAfterMs` do lock). Ou seja, **a janela está aberta**, mesmo que quieta: um agente esperando ou o dev lendo não fazem A ser finalizada. Janelas fechadas limpam a própria entrada no `shutdown()`. Janelas que travaram expiram pelo `seenAt`. _(Decisão de desenho: finalizar é irreversível, então só acontece quando ninguém mais está em A.)_

## 7. Compatibilidade

- **Usuário de uma janela só, sempre na mesma pasta:** nenhuma diferença visível. O contador `+N` nunca aparece.
- **Usuário de uma janela só que troca de pasta com o timer rodando:** a nova pasta começa sem tarefa (decisão 6). A sessão anterior pausa por inatividade e aparece em "Entrar num timer". Isso entra no CHANGELOG como mudança de comportamento.
- **Sessão em andamento na atualização:** é migrada para `sessions`. Nenhuma janela tem `windowTask` ainda, então todas começam sem tarefa e mostram "Entrar num timer (1)". O tempo já contado é preservado. Sem auto-join, nem na migração (decisão 6).
- **Versão antiga e versão nova ao mesmo tempo** (ex.: VS Code atualizado e Cursor ainda não, no mesmo diretório): a versão antiga rejeita o schema v2 na validação e trata como estado vazio. **Risco:** ela pode gravar um estado v1 por cima. Mitigação: o validador v2 aceita v1 (migração), e a versão nova não apaga `sessions` ao ler v1 (lê, migra, grava). A janela da versão antiga ainda pode sobrescrever sessões. Isso fica registrado no CHANGELOG como "atualize todos os editores".

## 8. Fora do escopo desta entrega

- Rateio de tempo entre tarefas.
- Limite máximo de sessões simultâneas.
- Uma visão do tipo painel ou webview das sessões.

## 9. A critério de quem implementa

- Nomes exatos de métodos, eventos e chaves l10n.
- Se a migração v1→v2 fica no validador ou num passo separado de `StateManager`.
- O texto exato do contador `+N` e do tooltip, desde que caiba no status bar com `statusBar.maxTaskNameLength`.
- A ordem e os ícones dos itens novos no menu e no seletor.
