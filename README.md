# Busca Ativa NSP / CCIH – Hospital dos Pescadores

App web para a visita diária do NSP e da CCIH no Pronto Socorro e na Clínica Médica. É um sistema **independente**, com projeto Firebase, logins e banco de dados próprios. Roda no GitHub Pages e grava no Drive pelo Apps Script.

O fluxo de uso é: **painel de leitos → abre o leito → admite o paciente (pode vir preenchido pelo censo) → check-list NSP + CCIH**.

## Arquivos

| Arquivo | O que é |
|---|---|
| `index.html` | Telas do app |
| `styles.css` | Visual |
| `config.js` | **Tudo o que se ajusta**: chaves do Firebase, URL do Apps Script, admins, leitos, itens dos check-lists, visitas por semana |
| `app.js` | Lógica |
| `logo.png`, `icon-*.png` | Logo e ícones do app |
| `sw.js`, `manifest.json` | Funcionamento offline e instalação como aplicativo |
| `firestore.rules` | Regras de segurança do banco |
| `apps-script/Code.gs` | Backend no Google (planilhas no Drive) |

## 1. Criar o projeto Firebase (uma vez)

1. Entre em **console.firebase.google.com** com a conta Gmail do NSP e clique em **Criar projeto** (ex.: `buscaativa-hospesc`). O Google Analytics não é necessário.
2. Em **Authentication → Começar**, ative **E-mail/senha**.
3. Ainda em **Authentication → Usuários → Adicionar usuário**, crie o primeiro administrador com o e-mail que está em `ADMIN_EMAILS` no `config.js` (hoje, `tercio@hospesc.com.br`) e uma senha.
4. Em **Firestore Database → Criar banco de dados**, escolha o modo de produção e a região `southamerica-east1` (São Paulo).
5. Em **Firestore → Regras**, apague o que estiver lá, cole o arquivo `firestore.rules` inteiro e clique em **Publicar**.
6. Em **Configurações do projeto (⚙️) → Seus apps → `</>` (Web)**, registre o app e copie os valores de `firebaseConfig` para o bloco `FIREBASE` do `config.js`.

Se mudar a lista de administradores, mude nos dois lugares: `ADMIN_EMAILS` no `config.js` e `adminsFixos()` no `firestore.rules`.

## 2. Publicar no GitHub Pages

1. Crie um repositório (ex.: `nvhospesc/buscaativa`) e envie todos os arquivos, menos a pasta `apps-script`.
2. Em **Settings → Pages**, escolha **Deploy from branch → main / root**. O app fica em `https://nvhospesc.github.io/buscaativa/`.
3. No Firebase, em **Authentication → Configurações → Domínios autorizados**, adicione `nvhospesc.github.io`.

## 3. Primeiro acesso e equipe

Entre com o administrador criado no passo 1.3; o perfil dele é criado sozinho. Depois cadastre a equipe em **👥 Usuários**: o app gera uma senha provisória aleatória (mostrada uma vez só na tela) e a pessoa cria a própria senha no primeiro acesso.

## 4. Apps Script (quando definir as planilhas de destino)

Siga o cabeçalho de `apps-script/Code.gs`: cole a `apiKey` do Firebase e os IDs das planilhas, depois publique como **App da Web**. Cole a URL `/exec` em `APPS_SCRIPT_URL` no `config.js`. A partir daí:

- cada busca ativa salva vira uma linha na aba `BUSCA_ATIVA` (atualizada se a visita for editada);
- admissões, saídas, transferências e bloqueios vão para a aba `MOVIMENTOS`;
- aparece o botão **☁ Importar direto do Drive** no censo.
- **cada notificação registrada na visita vira uma linha na planilha de respostas do formulário "Notificação – Núcleo de Segurança do Paciente"** (ID já preenchido no `Code.gs`). As colunas são encontradas pelo nome do cabeçalho; a coluna Status fica em branco para o NSP tratar como hoje. Uma notificação nunca é gravada duas vezes. Se o envio falhar (sem internet), ela fica marcada ⏳ e é reenviada ao abrir o painel.

A conta Google que publicar o Apps Script precisa ter **acesso de edição** à planilha de notificações.

### 4.1 Automático: censo às 08h e pacientes-dia às 17h

| Horário | Função | O que faz |
|---|---|---|
| 08h | `censoAutomatico` | Lê o censo do NIR e deixa o painel igual a ele, **sem ninguém abrir o app** |
| 17h | `pacientesDiaAutomatico` | Conta os pacientes do censo do NIR (por setor) → pacientes-dia **oficial** (`pdia__<data>` e aba `PACIENTES_DIA`) |

Para ligar:
1. No app, em **👥 Usuários**, crie o usuário robô (ex.: `censo.automatico@hospesc.com.br`, Membro, NSP). Anote a senha provisória.
2. No Apps Script: **⚙️ Configurações do projeto → Propriedades do script** → `ROBO_EMAIL` e `ROBO_SENHA`.
3. No `Code.gs`: preencha `APP_URL` (endereço do app no GitHub Pages), `CENSO_PLANILHA_ID` e, se quiser aviso por e-mail, `EMAIL_AVISO`.
4. Rode `testarCensoSemGravar()` e confira em **Execuções** o que seria feito (não grava nada).
5. Rode `instalarGatilhos()` uma vez e autorize. O Google executa entre a hora cheia e uns 15 min depois.

O script baixa `config.js` e `censo-core.js` do próprio app: a regra é **a mesma** do botão 📥 e não precisa ser copiada. Se o GitHub estiver fora do ar, usa a última cópia baixada.

**Regra de atualização pelo censo** (`censo-core.js`, igual no app e no automático):
- mesmo leito e mesmo nome (ou mesma data de admissão) → mesmo paciente; se o NIR corrigiu o nome, só o nome muda;
- paciente que aparece em **outro leito** → **transferência interna**: mantém a internação, então a ronda CCIH e a busca ativa NSP já feitas continuam valendo e os dispositivos vão junto;
- paciente que **sumiu** do censo → **saída automática** (registrada em `mov__` e na aba MOVIMENTOS);
- paciente novo → admissão; bloqueios e liberações seguem o censo; leito sem linha no censo não é tocado;
- **paciente em dois leitos** (o NIR "reserva" o leito de destino): conta e fica **um só**. Vale o leito onde ele já está no app com a visita mais recente; sem isso, o que está no app; sem isso, o primeiro do censo. O outro vira **reserva** (cartão mostra "🔖 Reservado pelo NIR para …"), não é admitido nem entra nos pacientes-dia. Se o paciente já tinha sido admitido nos dois leitos, a cópia sem visita recebe saída ("Duplicado no censo"). Nos pacientes-dia já gravados, o app também desconta o duplicado e usa o setor onde a ronda foi feita;
- **trava:** se o censo reconhecer menos da metade dos leitos ou mandar dar saída a mais da metade dos pacientes, **nada é aplicado**, aparece um aviso ⚠ no painel e (se configurado) sai um e-mail. Um administrador pode aplicar pelo 📥 depois de conferir.

## Dados (coleção única `busca_ativa_nsp`)

| Prefixo do documento | Conteúdo |
|---|---|
| `usuario__<e-mail>` | Perfil (nome, função, admin, ativo) |
| `leito__<leito>` | Paciente atual: nome, admissão, procedência, alergia, isolamento, dispositivos |
| `visita__<data>_<internação>` | Busca ativa NSP (uma por paciente por semana) |
| `ronda__<data>_<internação>` | Ronda CCIH (uma por paciente por dia) |
| `pdia__<data>` | Pacientes-dia oficial: censo do NIR às 17h (total e por setor) |
| `ocup__<data>` | Pacientes vistos no painel no dia (estimativa de pacientes-dia nos dias sem `pdia__`) |
| `mov__<data>_<id>` | Histórico de admissões, saídas, transferências e bloqueios (não pode ser apagado) |
| `config__censo` | Último censo importado (só nome, admissão, procedência, O₂ e isolamento) |
| `hm__<data>_<sessão>` | Sessão de observação de higiene das mãos (setor, turno, observador, categorias e oportunidades; sem nome de profissional) |

Idade, sexo, data de nascimento, CNS, CPF e evolução clínica **não são guardados**.

## Rotinas: busca ativa NSP (semanal) e ronda CCIH (diária)

O painel tem uma chave **🛡 Busca ativa NSP | 🧫 Ronda CCIH**. Cada modo mostra só os seus pendentes.

| | Busca ativa NSP | Ronda CCIH |
|---|---|---|
| Frequência | **Todos os pacientes, todos os dias** (`NSP_DIARIO: true` no `config.js`). Com `false`, volta a 1×/semana em 3 visitas, e só os grupos `nspDiario` ficam diários | Todos os pacientes, todos os dias (inclusive fim de semana) |
| Conteúdo | Alergia, itens de segurança (inclui sinalização de isolamento), notificações | Isolamento/precaução, SVD, CVC (check-list, curativo), AVP, O₂/VM e filtro, notificações |
| Some da lista | Depois da busca ativa do dia | Depois da ronda do dia |
| Planilha | Aba `BUSCA_ATIVA` | Aba `RONDA_CCIH` |

- A ronda CCIH abre preenchida com a última ronda; se nada mudou, **"Sem alterações – salvar ronda"** grava em um toque.
- O isolamento registrado na ronda CCIH aparece na busca ativa NSP, que confere a **sinalização** do isolamento.
- **Pacientes-dia = pacientes que receberam visita (ronda) no dia.** Dia sem visita não entra, para que dispositivos-dia (numerador) e pacientes-dia (denominador) venham dos mesmos pacientes avaliados. Visita não realizada também não entra. O censo do NIR das 17h (`pdia__`) e a estimativa pelo painel servem só para a **cobertura das visitas** (visitados ÷ internados).
- **Visita única** (`VISITA_UNICA: true` no `config.js`): o painel tem uma lista só e o leito abre **um formulário com as duas partes** (CCIH primeiro – isolamento e dispositivos –, depois NSP – segurança do paciente). Um botão salva as duas; o "Sem alterações" do topo salva a visita inteira. Por baixo continuam dois registros (`visita__` e `ronda__`), então indicadores, planilhas e PDF não mudam. Notificações ficam no registro da busca ativa. O leito só fica verde com as duas partes feitas; com uma só aparece "COMPLETAR VISITA (falta …)". Com `false`, volta a chave NSP | CCIH.
- **Visita obrigatória e completa:** na visita única não existe mais "salvar parcial". O que faltar fica marcado em vermelho e a tela rola até o primeiro campo. Datas de dispositivo aceitam **"data não registrada"**; check-list de inserção aceita **"Inserido fora do hospital"** (fica fora da adesão). Risco de queda (Morse) e LPP (Braden) não têm mais N/A.
- **Visita não realizada:** botão no topo do formulário, com motivo em texto livre (obrigatório). O paciente sai da lista do dia, o cartão mostra "🚫 Não realizada" e dá para fazer a visita depois (grava por cima). Não entra na conformidade NSP nem conta como ronda (o dia herda a última ronda). Colunas `nao_realizada` e `motivo_nao_realizada` nas abas BUSCA_ATIVA e RONDA_CCIH.
- **Formulários herdam o último registro:** a busca ativa NSP e a ronda CCIH novas já abrem com as respostas, dispositivos e enfermeiro(a) do último registro do paciente, com o botão **"Sem alterações"** para salvar com um toque depois de conferir no leito. A cobertura da busca ativa NSP = buscas ativas ÷ pacientes-dia.

## Observação de higiene das mãos (🧼)

Botão **🧼 Higiene das mãos** no painel. Segue a observação direta da OMS/Anvisa: sessões de cerca de 20 minutos, até 3 profissionais ao mesmo tempo, identificados **só pela categoria** (A, B, C…).

1. **Nova sessão:** setor e turno (Diurno/Noturno); o observador vem do login.
2. **Sessão:** um cartão por profissional, cronômetro de 20 min (só avisa, não encerra). Tocar em **+ Oportunidade** → marcar o(s) momento(s) → tocar na ação (Álcool, Água e sabão, Não realizada): salva na hora. **Desfazer último** corrige erro. O ✕ tira o profissional da tela e libera a vaga (o que já foi registrado continua).
3. **Encerrar:** resumo da sessão e envio para a planilha.
4. **📊 Painel:** adesão do mês, do mês passado ou do trimestre; progresso da meta de **200 oportunidades por setor**; adesão por setor, categoria (menos de 10 obs. = "amostra pequena"), momento e ação. Mostra só o que foi registrado pelo app.

**Planilha:** cada oportunidade vira **uma linha** na aba `Respostas ao formulário 1` da planilha "Observação de Higiene de Mãos - CM (respostas)" (a mesma do Google Forms), nas colunas do formulário: Carimbo, Categoria, Oportunidades observadas, Material utilizado, Setor, Turno. Uma oportunidade com mais de um momento vai com os momentos separados por `; `. O Apps Script cria no fim do cabeçalho as colunas extras do app: ID da oportunidade, ID da sessão, Profissional na sessão, Observador, Início e Fim da sessão, Origem. Nada é gravado duas vezes.

**Offline:** a sessão em andamento fica no aparelho, mesmo se o app for fechado. Ao encerrar, a sessão vai para o Firestore (`hm__<data>_<id>`) e para uma fila própria de envio; ela só sai da fila quando a planilha confirma (reenvio ao reconectar, ao abrir o módulo e a cada 2 min).

**Apps Script (uma vez):** no editor do Apps Script, **＋ → Script**, nome `HigieneMaos`, cole `apps-script/HigieneMaos.gs`. No `Code.gs`, dentro do `switch` do `doPost`, acrescente a linha `case 'nsp_hm': return _json(_gravarHigieneMaos(req.itens || [], email));`. Depois **Implantar → Gerenciar implantações → ✏️ → Versão: Nova versão → Implantar** (a URL `/exec` não muda). A conta que publica o script precisa ter acesso de edição à planilha de higiene das mãos.

Textos de setores, categorias, momentos e ações: bloco `HM` do `config.js` (iguais aos do Google Forms).

## Exportar notificações (administrador)

Enquanto o Apps Script não estiver rodando, o administrador usa **📤 Exportar notificações** no painel: escolhe o período, toca em **Copiar linhas** e cola na coluna A da primeira linha vazia da planilha de respostas do NSP (ou baixa o CSV). Depois toca em **Marcar como lançadas**: assim elas não são reenviadas quando o Apps Script começar a funcionar.

## Uso sem internet (offline)

O app funciona sem internet depois do **primeiro acesso online** no aparelho (é nesse acesso que ele guarda as telas, o login e os dados).

- **Telas:** o `sw.js` (service worker) guarda os arquivos do app e as bibliotecas no aparelho. No celular, use "Adicionar à tela inicial" para abrir como aplicativo.
- **Login:** a pessoa continua logada no aparelho até tocar em "Sair". Sem internet não é possível sair nem entrar com outro usuário.
- **Dados:** leitos e visitas da semana ficam no cache do aparelho. Tudo o que for salvo offline (admissões, visitas, saídas, notificações) fica guardado e é **enviado sozinho quando a conexão voltar**, inclusive se o app for fechado e aberto de novo depois.
- **Planilhas (Apps Script):** os envios ficam numa fila no aparelho e são repetidos ao reconectar, ao abrir o painel e a cada 2 minutos. As notificações só são marcadas como enviadas depois que a planilha confirma.
- **Indicação na tela:** uma faixa amarela avisa quando está sem internet, e a linha de status no rodapé do painel mostra se há dados aguardando envio.
- **Precisa de internet:** primeiro acesso, cadastrar usuário, importar o censo direto do Drive e sair do sistema.

Ao publicar uma versão nova do app, troque `VERSAO` no `sw.js` para os aparelhos baixarem a atualização.

## Leveza (celulares antigos)

- Sem fontes baixadas da internet (usa a fonte do próprio celular), sem animações nem efeitos de desfoque.
- Imagens comprimidas; o app inteiro (sem o Firebase) tem cerca de 50 KB compactado.
- O Firebase é baixado uma vez e fica guardado no aparelho; o leitor de planilhas (~900 KB) só é baixado se alguém importar o censo por arquivo.
- Código compatível com navegadores antigos (sem sintaxe recente de JavaScript). Para funcionar offline, o celular precisa de Android com Chrome atualizável ou iPhone com iOS 11.3 ou mais novo.

## Modo local (treinamento)

Abra `index.html?local=1`: os dados ficam só no navegador do aparelho, sem login e sem nuvem. Serve para treinar a equipe.

## Segurança e LGPD

- **Sem senha padrão no código.** Cada cadastro recebe uma senha provisória aleatória.
- **Sair apaga o aparelho.** Ao tocar em Sair, o app envia o que falta e apaga do celular a cópia offline (pacientes, visitas, fila de envio).
- **Hipótese diagnóstica (HD) não é guardada.** Para apagar a HD já gravada, rode `limparHDAgora` uma vez no Apps Script.
- **Anonimização automática.** Depois de `MESES_IDENTIFICADO` meses (padrão 12), o nome do paciente vira iniciais + código (ex.: MDS-3F9A) no app e nas planilhas; os indicadores não mudam. Para ligar, rode `instalarGatilhoLGPD` uma vez (todo dia às 03h).
- **Apps Script só aceita quem tem perfil ativo no app**, não basta ter conta no Firebase.
- **Chaves de API restritas:** a chave do app (config.js) só vale no site do GitHub Pages; o Apps Script usa uma chave própria (`FIREBASE_API_KEY` no Code.gs).
