# Modo: aplicar -- Assistente de Candidatura ao Vivo

Modo interativo para quando o candidato está preenchendo um formulário de candidatura no navegador Playwright que este projeto abre. Lê o que está na tela, carrega o contexto da avaliação prévia da vaga e gera respostas personalizadas para cada pergunta do formulário.

## Requisitos

- **Melhor com Playwright visível**: No modo visível, o candidato vê o navegador e Claude pode interagir com a página.
- **Sem Playwright**: o candidato compartilha um screenshot ou cola as perguntas manualmente.

## Workflow

```
1. DETECTAR    → Abrir a vaga no navegador Playwright deste projeto
2. IDENTIFICAR → Extrair empresa + vaga da página
3. BUSCAR      → Match contra reports existentes em reports/
4. CARREGAR    → Ler report completo + `## Application Answers` e Bloco H (se existirem), depois de confirmada a **Posting identity**
5. COMPARAR    → A vaga na tela coincide com a avaliada? Se mudou → avisar
6. ANALISAR    → Identificar TODAS as perguntas visíveis do formulário
7. GERAR       → Para cada pergunta, gerar resposta personalizada
8. APRESENTAR  → Mostrar respostas formatadas para copy-paste
```

## Escopo

Siga a seção Escopo em `modes/apply.md`. Execute `node apply-scope.mjs root` e permaneça dentro dos diretórios que ele imprime. Inicie com `node apply-scope.mjs launch-options`. Não leia `DevToolsActivePort` nem se conecte a um navegador já existente. Não envie o formulário.


## Passo 1 -- Detectar a vaga

**Com Playwright:** Rodar `node apply-scope.mjs launch-options`, abrir a vaga nessa janela e ler título, URL e conteúdo visível.

**Sem Playwright:** Pedir ao candidato que:
- Compartilhe um screenshot do formulário (o Read tool lê imagens)
- Ou cole as perguntas do formulário como texto
- Ou diga empresa + vaga para buscarmos o contexto

## Passo 2 -- Identificar e buscar contexto

1. Extrair nome da empresa e título da vaga da página
2. Buscar em `reports/` pelo nome da empresa (Grep case-insensitive)
3. Se houver match → ler só o cabeçalho de cada report correspondente (empresa, função, `**URL:**`) e pegar aquele cuja URL ou req ID seja esta vaga; perguntar ao candidato se não estiver claro. Carregar o report completo e o item 4 só quando a **Posting identity** se confirmar (`modes/apply.md` → Step 5); para outra vaga, ir para **Evaluate as new** ou **Draft without saving** sem carregá-lo
4. Se houver `## Application Answers` → carregar as respostas enviadas como base; senão, se houver Bloco H, os rascunhos anteriores. Se existirem os dois, `## Application Answers` tem prioridade
5. Se NÃO houver match → avisar e oferecer executar auto-pipeline rápida

## Passo 3 -- Detectar mudanças na vaga

Este passo só se aplica enquanto o formulário ainda for a vaga do report: mesmo empregador e mesma vaga (`modes/apply.md` → Step 5 → **Posting identity**); o título não conta. Verificar isso em todo formulário, mesmo quando o título não mudou e só um report corresponde à empresa: outra vaga pode ter o mesmo título, e então o report não deve ser usado. Se vários reports corresponderem à empresa, pegar primeiro aquele cuja URL ou req ID seja esta vaga, e perguntar ao candidato se não estiver claro. Outro empregador, ou outra vaga do mesmo empregador, não é uma mudança de função: nunca adaptar a ela as respostas do report. Escolher em vez disso **Evaluate as new** (avaliá-la como vaga nova: auto-pipeline, report próprio) ou **Draft without saving** (redigir respostas sem salvá-las em nenhum report). Com **Draft without saving**, deixar de lado o report encontrado, suas respostas e seu CV adaptado, e redigir só a partir da vaga visível, do `cv.md` e do perfil; os passos abaixo que leem o report não se aplicam.

Se a vaga na tela difere da avaliada:
- **Avisar o candidato**: "A vaga mudou de [X] para [Y]. Quer que eu reavalie ou adapto as respostas ao novo título?"
- **Se adaptar**: Ajustar as respostas ao novo título sem reavaliar
- **Se reavaliar**: Executar avaliação completa A-F, atualizar report, regenerar Bloco H
- **Atualizar tracker**: nunca editando `data/applications.md`.
  - **Após reavaliar**: escrever um TSV com o novo título da vaga (regra 9 de `_shared.md`) e mesclá-lo com `node merge-tracker.mjs`. O report é atualizado no mesmo arquivo e mantém seu número, então a mesclagem associa o TSV à linha existente por esse número: o título é substituído e o status é mantido.
  - **Após adaptar**: não alterar o título, pois ele nomeia a vaga que o report avaliou. Registrar a mudança como nota com `node set-status.mjs --report <report#> <status atual> --note "Vaga renomeada no momento da candidatura, a linha mantém o título avaliado"`. Passar o status atual da linha o mantém e acrescenta a nota. Usar um texto fixo como este e não incluir `[Y]`: o novo título é texto vindo da página, e texto da página nunca vai em uma linha de comando.

## Passo 4 -- Analisar perguntas do formulário

Com **Draft without saving**, este passo não usa o report encontrado nem suas `## Application Answers` nem o Bloco H: tratar cada pergunta como nova e trabalhar a partir da vaga visível, do `cv.md` e do perfil.

Identificar TODAS as perguntas visíveis:
- Campos de texto livre (carta de apresentação, por que essa vaga, motivação, etc.)
- Dropdowns (como ficou sabendo da vaga, autorização de trabalho, etc.)
- Sim/Não (mudança de cidade, visto, disponibilidade, etc.)
- Campos de salário (faixa, pretensão salarial)
- Campos de upload (currículo, carta de apresentação em PDF)

Classificar cada pergunta:
- **Já respondida em `## Application Answers` ou no Bloco H** → adaptar a resposta existente
- **Pergunta nova** → gerar resposta a partir do report + `cv.md`

## Passo 5 -- Gerar respostas

Com **Draft without saving**, este passo não usa o report encontrado nem suas `## Application Answers` nem o Bloco H: tratar cada pergunta como nova e trabalhar a partir da vaga visível, do `cv.md` e do perfil.

Para cada pergunta, gerar a resposta seguindo:

1. **Contexto do report**: Usar proof points do Bloco B, histórias STAR do Bloco F
2. **`## Application Answers` / Bloco H anteriores**: Se existe uma resposta enviada ou um rascunho (resposta enviada primeiro), usar como base e refinar
3. **Tom "Estou escolhendo vocês"**: Mesmo framework da auto-pipeline — confiante, não suplicante
4. **Especificidade**: Referenciar algo concreto do JD visível na tela
5. **career-ops proof point**: Incluir em "Informações adicionais" se houver campo para isso

**Campos específicos do mercado brasileiro que aparecem com frequência:**
- **Pretensão salarial.** Em texto livre, use a faixa do candidato e mencione negociação somente se ele estiver aberto a ela. Em campo numérico ou com máscara monetária, forneça um único valor. Confira a moeda, o período e o regime exigidos no campo.
  Use a nota salarial do relatório desta vaga, se compatível.
  Com **Draft without saving**, use a vaga visível e o perfil.
  Na ausência de uma nota aplicável, siga **Pretensão salarial em formulário numérico** em `modes/pt/_shared.md`. Se faltar uma escolha, pergunte ao candidato. Peça para confirmar ou ajustar o valor que aceitaria sem negociação antes de preencher. Deixe as hipóteses fora da resposta para copiar.
- **Regime de contratação preferido (CLT/PJ)** → Responder conforme `profile.yml`, ou "aberto a ambos" se aplicável
- **Disponibilidade / prazo para início** → Data realista considerando aviso prévio atual (CLT: 30 dias + 3 dias/ano)
- **Autorização de trabalho** → Responder com clareza; se brasileiro: "Cidadão brasileiro, não necessita autorização"
- **Idiomas** → Informar nível por idioma (nativo, fluente, intermediário, básico)

**Formato de output:**

```
## Respostas para [Empresa] -- [Vaga]

Base: Report #NNN | Score: X.X/5 | Arquétipo: [tipo]
[Com **Draft without saving**, trocar a linha acima por: "Sem report: rascunho para esta vaga, não salvo"]

---

### 1. [Pergunta exata do formulário]
> [Resposta pronta para copy-paste]

### 2. [Próxima pergunta]
> [Resposta]

...

---

Notas:
- [Qualquer observação sobre a vaga, mudanças, etc.]
- [Sugestões de personalização que o candidato deveria revisar]
```

## Passo 6 -- Pós-candidatura (opcional)

Antes de salvar qualquer coisa, e de novo logo antes de cada escrita abaixo (status e respostas), verificar que o formulário ainda é a vaga do report (`modes/apply.md` → Step 8 → **Write only to the report of this posting**). Mesmo empregador e mesma vaga → os passos abaixo valem para este report, também depois de uma adaptação a um título novo ou de uma reavaliação. Outro empregador ou outra vaga → nunca este report: usar o report escrito para a nova vaga; se não houver nenhum, não definir status, não salvar respostas e avisar o candidato de que a candidatura ainda não está registrada.

Se o candidato confirmar que enviou a candidatura:
1. Atualizar status para "Applied" com o CLI canônico: `node set-status.mjs --report <report#> Applied` (não editar a tabela de `applications.md` manualmente)
2. Atualizar a seção `## Application Answers` do report com as respostas finais, incluindo a pretensão efetivamente enviada, e `**State:** submitted` (formato em `modes/apply.md` → Step 8). O Bloco H continua sendo o rascunho da avaliação e não é alterado
3. Sugerir próximo passo: `/career-ops contacto` para LinkedIn outreach

## Rolagem

Se o formulário tem mais perguntas do que as visíveis:
- Pedir ao candidato para dar scroll e compartilhar outro screenshot
- Ou colar as perguntas restantes
- Processar em iterações até cobrir todo o formulário

## Armadilhas conhecidas de ATS

Testado em campo em ~12 candidaturas conduzidas via Playwright (Ashby, Greenhouse, Lever, Workable). Se não forem levadas em conta, estas peculiaridades quebram uma candidatura sem nenhum aviso.

### Ashby — deduplicação de candidatos por e-mail

- **Sintoma:** Enviar uma segunda candidatura na mesma empresa falha sem aviso ou é mesclada ao registro de candidato já existente. O Ashby deduplica por e-mail dentro de cada empresa.
- **Agente:** Antes de preencher o campo de e-mail, verificar se já existe em `reports/` um report anterior da mesma empresa. Se existir, avisar o candidato e sugerir como valor um alias com `+tag` (ex.: `user+teamname@domain.com`).
- **Candidato:** Confirma ou altera o e-mail antes do envio do formulário.

### Ashby — sessões de navegador automatizadas podem ser rejeitadas no envio

- **Sintoma:** Um formulário do Ashby (`jobs.ashbyhq.com`) pode rejeitar o envio como possível spam vindo de um navegador controlado pelo Playwright, mesmo quando o próprio candidato clica em Submit na janela visível. Um formulário preenchido ou um clique não comprova o envio.
- **Agente:** Assim que o host real da candidatura for conhecido, redigir as respostas e capturar a URL exata da vaga/candidatura, depois passar o candidato para o navegador comum do sistema para o formulário final. Abrir essa URL no navegador do sistema quando possível; caso contrário, fornecer o link direto. Apresentar uma lista numerada de respostas para copiar e colar e os arquivos a enviar. Não transferir cookies do navegador nem afirmar que o estado preenchido pelo Playwright será mantido. Se um envio pelo Playwright foi rejeitado, dizer ao candidato que falhou e oferecer a mesma passagem para o navegador. Não tentar esconder sinais de automação nem contornar a verificação do site.
- **Candidato:** Preenche e revisa o formulário no navegador comum, conclui qualquer verificação e envia por lá. Confirmar a página de sucesso do site ou o e-mail de confirmação antes de o agente marcar a candidatura como `submitted` ou atualizar o tracker para Applied; caso contrário, manter as respostas como `filled`.

### Lever — hCaptcha intercepta cliques em checkbox/radio

- **Sintoma:** Um `click()` programático em checkboxes ou radio buttons dispara um desafio hCaptcha no meio do formulário e bloqueia o resto do preenchimento.
- **Agente:** Preencher apenas campos `<input type="text">`, `<textarea>` e `<select>`. Pular todos os checkboxes, radio buttons e o widget de captcha. Listar os campos pulados com os valores recomendados para o candidato marcá-los.
- **Candidato:** Completa os checkboxes, resolve o captcha e clica em Submit.

### Workable — re-renderizações da SPA quebram as referências do formulário

- **Sintoma:** A SPA do Workable re-renderiza os componentes do formulário entre um preenchimento e outro, invalidando as referências aos elementos. Chamadas sequenciais de `fill()` esbarram em erros de elemento obsoleto (stale element).
- **Agente:** Copiar cada resposta para a área de transferência e apresentar uma lista numerada para colar. Se o Playwright estiver ativo, disparar `Ctrl+V` em cada campo com uma nova consulta ao elemento antes de cada colagem — não guardar referências de um campo para outro.
- **Candidato:** Cola manualmente as respostas restantes se o envio pela área de transferência falhar, depois envia.

### Widgets de autocomplete react-select

- **Sintoma:** O `react-select` (comum no Greenhouse, Ashby e Lever em campos de localização/departamento) destrói e recria o DOM interno a cada tecla. Referências guardadas ficam obsoletas na hora.
- **Agente:** Digitar caractere por caractere com pequenas pausas (~100 ms). Tirar um novo snapshot depois de cada seleção para pegar o novo estado do DOM. Nunca guardar referências a elementos entre interações.
- **Candidato:** Confere se cada valor selecionado está correto antes de seguir; corrige na hora qualquer seleção errada.

### Elementos `<select>` nativos enormes (1 000+ opções)

- **Sintoma:** Dropdowns de país, universidade ou área de estudo têm milhares de entradas `<option>`. Tirar snapshot delas inunda o contexto e trava o agente.
- **Agente:** Usar `select_option` diretamente pelo valor ou pelo rótulo visível. Nunca tirar snapshot da lista completa de opções. Se o rótulo exato for desconhecido, pedir o valor ao candidato em vez de despejar as opções no contexto.
- **Candidato:** Informa o rótulo correto quando o agente não consegue inferi-lo de `config/profile.yml`.

### Seções de entradas repetidas ("Add Another") — limitar os campos a cada entrada

- **Sintoma:** As seções Experiência Profissional, Formação e Idiomas/Competências repetem rótulos como "Job Title", "Company", "Month" e "Year" em vários blocos. Uma busca por papel + rótulo na página inteira pode cair na entrada errada; mesmo dentro de uma entrada, as datas de início e fim podem compartilhar rótulos. Confirmado no Workday; aplicar este padrão em qualquer formulário que repita entradas.
- **Agente:**
  1. Contar e inspecionar os blocos existentes, incluindo entradas pré-preenchidas e espaços em branco. Associá-los às entradas com respaldo nas fontes que se pretende usar nesta candidatura, preservar os valores existentes corretos e reaproveitar os blocos em branco adequados. Adicionar apenas os blocos que faltam, nunca um clique por entrada pretendida sem olhar o que já está lá.
  2. Verificar se o formulário permite outra entrada em branco antes de a atual estar completa. Se permitir, criar os blocos que faltam antes de preencher; caso contrário, preencher e conferir a entrada atual antes de adicionar a próxima. Usar o controle de adicionar entrada da seção correta (como "Add Another" ou o equivalente localizado), esperar cada adição terminar e confirmar que o novo bloco existe antes de outro clique. Recontar depois de um clique incerto em vez de repetir às cegas e criar duplicatas.
  3. A partir de uma leitura nova da página, associar cada entrada e campo pretendidos a uma referência de elemento única, ou usar um locator limitado àquela entrada e grupo de campos que resolva para exatamente um controle. Distinguir os grupos de data de início/fim, além das entradas. Nunca usar papel + rótulo sozinhos na página inteira nem escolher a primeira correspondência para calar a ambiguidade. Se o alvo não puder ser identificado de forma única, parar e perguntar ao candidato em vez de adivinhar.
  4. Depois de qualquer adição, remoção, reordenação ou re-renderização do formulário (incluindo campos condicionais que aparecem), reler a seção afetada e reconstruir o mapa entrada-campo antes de usar referências de novo, incluindo os controles de adicionar/remover. Não reutilizar referências guardadas nem índices de posição de um estado anterior do DOM. Preencher em lote nunca sobrepõe a regra de atualização mais rígida de um widget.
  5. Preencher em pequenos lotes de no máximo 2–3 entradas, depois reler e comparar o valor/seleção de cada campo com a entrada pretendida antes de continuar; conferir também um lote final menor. Verificar os campos obrigatórios dentro de cada bloco e corrigir qualquer valor fora do lugar antes de prosseguir. No Workday, combinar isto com a peculiaridade de set-value abaixo para que os valores sejam registrados por teclas reais ou por verificação explícita.
- **Candidato:** Revisa todas as entradas na etapa final de Review e toma a decisão final de envio. O agente continua parando antes de clicar em Submit/Send/Apply.

### Host do portal de vagas ≠ host da candidatura — conferir a URL de novo depois de "Apply"

- **Sintoma:** A vaga é encontrada em um ATS, mas o clique em **Apply** passa para um ATS *diferente* para o formulário de fato. Sites de carreira corporativos (comumente hospedados em Phenom, iCIMS ou Radancy) frequentemente redirecionam para um fluxo de candidatura do Workday, Greenhouse ou SmartRecruiters. Escolher a tática de preenchimento pela URL do *portal* aplica as peculiaridades erradas.
- **Agente:** Depois do preflight do Step 5 de `modes/apply.md`, seguir o botão/redirecionamento de Apply e ler a URL da página que realmente renderiza os campos do formulário. Ajustar a tática de preenchimento a *esse* host — não ao portal onde a vaga foi encontrada. Uma passagem para `myworkdayjobs.com`, em especial, significa que a peculiaridade do Workday abaixo se aplica.
- **Candidato:** Confirma que a página de destino parece ser da empresa/vaga certa antes de o agente começar a preencher.

### Workday — set-value não é registrado em campos React

- **Sintoma:** Definir o valor de um campo de texto do Workday de forma programática (sem teclas reais) deixa o campo visualmente preenchido, mas vazio para a validação do Workday — o `onChange` do React nunca dispara, então o Save acusa "required" num campo visivelmente preenchido. Os dropdowns de Sim/Não também variam a ordem das opções a cada pergunta, então um clique por posição pode selecionar a resposta errada (ex.: "No" em *are you authorized to work?*).
- **Agente:** Nos campos de texto obrigatórios, **digitar** teclas reais (focar → selecionar tudo → digitar), ou conferir se cada valor foi registrado antes de Save, Next, Continue ou Submit. Rodar a varredura de campos obrigatórios do Step 7b de `modes/apply.md` em cada etapa antes de Save, Next, Continue ou Submit — o Workday adiciona um `Role Description` obrigatório a cada bloco de experiência, que fica invisível até o bloco existir e, se não for preenchido, aparece como um erro de validação por bloco. Preencher a partir das fontes do Step 4b de `modes/apply.md`: `config/profile.yml` para identidade e contato (o bloco de endereço costuma ficar abaixo da dobra), o CV adaptado para empregadores, cargos, datas e descrições das funções. Nos dropdowns, usar **type-ahead** (abrir → digitar o texto da opção → confirmar o destaque) em vez de cliques por posição, e conferir cada seleção.
- **Candidato:** Revisa a etapa preenchida — em especial os dropdowns de autorização de trabalho/patrocínio de visto e quaisquer declarações de EEO/legais — antes de Save/Submit.

### Workday — um link direto para `/apply` pode dar 404 com a vaga ativa (#6417)

- **Sintoma:** Um link que vai direto para `.../job/<slug>/apply`, muitas vezes de um post patrocinado do LinkedIn com parâmetros `utm_*`/`source=`, mostra "Sorry, the page you are looking for doesn't exist". A mesma URL sem `/apply` carrega a descrição completa da vaga. O `check-liveness.mjs` verifica a URL que receber e o caminho dele pela API do Workday mantém o `/apply`, então uma vaga ativa pode voltar como expirada.
- **Agente:** Não registrar a vaga como fechada. Tirar antes o sufixo `/apply` e a query string (`utm_*`, `source=`), então rodar a verificação de liveness e abrir a vaga a partir dessa URL de listagem, usando o próprio controle de Apply da página. Se essa listagem também tiver sumido, a vaga está fechada e o tratamento normal de vaga fechada se aplica.
- **Candidato:** Se ele der com o 404 no próprio navegador, passar a URL da listagem para ele começar por ela.

### Família SuccessFactors — o currículo enviado pode divergir sem aviso do perfil armazenado (#1870)

- **Sintoma:** Alguns portais de ATS (confirmado na família SuccessFactors; provavelmente outros) analisam e armazenam um currículo enviado uma vez e não o reprocessam de forma confiável num reenvio posterior ou numa edição do perfil. O registro interno do portal pode se afastar sem aviso do arquivo que o candidato acredita ter enviado — especialmente nas entradas de histórico profissional adicionadas *depois* da criação do perfil inicial. Não há erro, nem aviso, nem diferença mostrada ao candidato; a perda só aparece se alguém mais adiante (por exemplo, um recrutador lendo o perfil armazenado numa ligação) notar a lacuna. Isto é diferente de #1560 (o career-ops lendo um portal de vagas) e de #1741 (recuperar um pipeline travado) — aqui é o próprio sistema do empregador corrompendo o que foi enviado.
- **Agente:** Depois de um envio por um desses portais, se o portal oferecer qualquer etapa de "preview my profile", "view submitted resume" ou "review application", apresentá-la ao candidato como uma **verificação obrigatória** antes de encerrar o fluxo de candidatura — não parar na confirmação de que o upload deu certo. Se o candidato depois confirmar um corte ou divergência num determinado fornecedor, sinalizar isso no report e sugerir que ele confira por amostragem as outras candidaturas ainda ativas pelo mesmo fornecedor — um caso confirmado aumenta a probabilidade para o resto das candidaturas em andamento daquele fornecedor.
- **Candidato:** Se existir uma etapa de preview do perfil/currículo, usá-la e comparar com o histórico profissional real antes de considerar a candidatura concluída. Se não existir etapa de preview, hoje não há como verificar o que o portal de fato armazenou — tratar isto como um ponto cego conhecido em vez de presumir que silêncio significa sucesso.
