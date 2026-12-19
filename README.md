<div align="center">

<img src="src-tauri/icons/128x128.png" width="96" alt="Ícone do Nosso Bloco">

# Nosso Bloco

**Bloco de notas compartilhado entre o computador e os celulares Android da casa.**<br>
Sem nuvem e sem conta: o próprio computador é a central.

![Windows 10 | 11](https://img.shields.io/badge/Windows-10%20%7C%2011-0078D4)
![Android 8+](https://img.shields.io/badge/Android-8%2B-3DDC84?logo=android&logoColor=white)
![Tauri 2](https://img.shields.io/badge/Tauri-2-24C8DB?logo=tauri&logoColor=white)
![React 19](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black)
![Rust 1.91+](https://img.shields.io/badge/Rust-1.91%2B-B7410E?logo=rust&logoColor=white)

[Sobre](#-sobre) · [Telas](#-telas) · [Funcionalidades](#-funcionalidades) · [Como funciona](#-como-funciona) · [Segurança](#-segurança-e-privacidade) · [Instalação](#-instalação-e-primeiro-uso) · [Desenvolvimento](#-desenvolvimento) · [Estrutura](#-estrutura-do-projeto) · [Dados](#-onde-ficam-os-dados) · [Tecnologias](#-tecnologias)

<br>

<img src="docs/img/pc-central.png" width="860" alt="Nosso Bloco no computador: blocos na barra lateral, lista de notas e uma lista do mercado sendo editada ao mesmo tempo por outra pessoa">

</div>

## ✨ Sobre

O **Nosso Bloco** é um bloco de notas para a família anotar junto: lista do mercado, contas do mês, roteiro de viagem, ideias soltas. Quem está conectado edita ao mesmo tempo e vê as mudanças dos outros na hora.

As notas não ficam na nuvem. O **computador de casa** guarda tudo e repassa as mudanças, e os celulares se conectam direto nele, por uma conexão criptografada de ponta a ponta. Ninguém precisa criar conta, e não há servidor para manter.

O app foi feito para qualquer pessoa da casa usar, mesmo quem não tem intimidade com tecnologia: poucas telas, textos diretos e tudo em português.

## 📸 Telas

<table>
  <tr>
    <td align="center"><img src="docs/img/celular-inicio.png" width="190" alt="Lista de notas no celular, com notas fixadas, blocos coloridos e busca"><br><b>Início</b><br><sub>Notas fixadas, blocos e busca</sub></td>
    <td align="center"><img src="docs/img/celular-nova-nota.png" width="190" alt="Janela Nova nota, com a caixinha Compartilhar e a escolha entre nota, lista de tarefas e desenho"><br><b>Nova nota</b><br><sub>Compartilhada ou só sua</sub></td>
    <td align="center"><img src="docs/img/celular-desenho.png" width="190" alt="Desenho da planta de uma sala, com as cores, as espessuras e as ferramentas"><br><b>Desenho</b><br><sub>Caneta, formas, cores e zoom</sub></td>
    <td align="center"><img src="docs/img/celular-bloqueio.png" width="190" alt="Tela de bloqueio com campo de senha e botão Usar a digital"><br><b>Bloqueio</b><br><sub>Senha ou digital</sub></td>
  </tr>
</table>

<sub>As telas usam os dados de exemplo do modo de demonstração.</sub>

## 🧩 Funcionalidades

**✍️ Escrever**

- Notas com títulos, negrito, marca-texto e listas de tarefas.
- Notas fixadas no topo, cores, busca que ignora acentos e lixeira por 30 dias.

**👥 Compartilhar**

- Edição ao mesmo tempo, com o cursor e o nome de quem está na mesma nota.
- **Blocos** organizam as notas, e cada bloco define quem vê: todos do grupo, algumas pessoas, só você (em todos os seus aparelhos) ou só aquele aparelho (a nota nunca sai dele).
- **Nota compartilhada ou só sua:** na **Nova nota**, a caixinha **Compartilhar com …** decide. Desmarcada, a nota vai para um bloco só seu (o app cria **Minhas notas** se precisar). Sem conexão, a nota nova fica só sua. Dá para mudar depois pelo menu **⋯** da nota.

**🎨 Desenhar**

- Caneta, marca-texto, borracha e formas (linha, seta, retângulo e círculo), com 8 cores e 3 espessuras.
- No celular, um dedo desenha e dois dedos movem e dão zoom. No computador, o mouse desenha e **Ctrl + roda** dá zoom.
- Num desenho compartilhado, todos desenham ao mesmo tempo, e aparece um ponto com o nome de cada pessoa.

**🔒 Proteger**

- Bloqueio do app, desligado por padrão: senha e, no celular, também a digital. Ao abrir, a pessoa escolhe como entrar.

**💻 No computador**

- O app continua rodando perto do relógio do Windows com a janela fechada e pode iniciar junto com o Windows.
- A barra lateral pode ser recolhida, para sobrar mais espaço para a nota.

## 🧭 Como funciona

```mermaid
flowchart LR
    C1["📱 Celular"]
    C2["📱 Celular"]
    R(["🔁 Relay público do iroh<br/>repassa sem conseguir ler"])
    PC["💻 Computador central<br/>guarda todas as notas"]

    C1 <-->|"conexão direta"| PC
    C2 <-.->|"quando a direta<br/>não é possível"| R
    R <-.-> PC
```

- **O computador é a central.** Ele guarda todas as notas e repassa as mudanças. Os celulares não falam entre si: tudo passa por ele.
- **A conexão é direta e criptografada** (QUIC com TLS 1.3, pela biblioteca [iroh](https://www.iroh.computer)). Quando a ligação direta não é possível, por exemplo no 4G, um *relay* público do iroh repassa os pacotes, sem conseguir ler o conteúdo.
- **As edições se juntam sozinhas.** Cada nota é um documento [Yjs](https://yjs.dev): duas pessoas podem escrever ao mesmo tempo, ou até sem conexão, e nada se perde quando as versões se juntam.

### O computador precisa ficar ligado?

Para os celulares editarem e receberem as mudanças uns dos outros, sim:

| Situação | O que acontece nos celulares |
| --- | --- |
| 💻 Computador ligado e com o app aberto (pode estar só perto do relógio) | Todos editam juntos e veem as mudanças na hora |
| 💤 Computador desligado ou em suspensão | Os celulares abrem **só para leitura**, com o que sincronizaram por último |
| 📴 Celular sem internet | Ele abre **só para leitura** |
| ✏️ **Permitir editar sem conexão** ligado em *Ajustes* (vem desligado) | Dá para editar mesmo sem conexão; ao reconectar, tudo se junta sem perder o que cada um escreveu |

## 🔐 Segurança e privacidade

- **Só entra quem é convidado.** O convite é um QR code que vale 15 minutos e funciona uma vez.
- **Cada aparelho tem a sua chave** (Ed25519). A central recusa conexões de chaves que não pareou.
- **Tudo trafega criptografado** de ponta a ponta (QUIC com TLS 1.3). Nem o relay consegue ler.
- **Nada fica aberto para a internet.** O app não abre portas no roteador (UPnP desligado) e não aceita conexões de fora do grupo.
- **Perdeu um celular?** No computador, vá em *Ajustes → Pessoas e aparelhos → Remover*. O aparelho para de sincronizar na hora e apaga as notas compartilhadas assim que se conectar de novo.
- **O editor não carrega nada da internet**, e links não abrem dentro do app.

<details>
<summary><b>Como funciona o bloqueio do app</b></summary>

<br>

- Ele tranca a entrada, mas **não criptografa** as notas guardadas no aparelho.
- A senha tem pelo menos 4 caracteres e pode ser só números. Ela nunca é guardada, só uma impressão dela (PBKDF2-SHA256 com sal, 600 000 voltas).
- O app tranca ao abrir, ao trocar de app, ao apagar a tela e, no computador, ao fechar a janela (ela vai para perto do relógio). A janela da digital e o leitor de QR code não trancam.
- 5 senhas erradas pedem uma espera de 30 s, que dobra a cada 5 erros (até 1 hora), mesmo fechando o app.
- No computador, a sincronização com os celulares continua com o app trancado.
- No celular, **qualquer digital cadastrada no Android** destranca, não só a sua: cadastre ali só as digitais de quem pode abrir o app.
- Na tela de apps recentes, a miniatura do app não mostra as notas no Android 13 ou mais novo. Nas versões anteriores, ela mostra a última tela, mesmo com o app trancado.

</details>

<details>
<summary><b>Esqueci a senha</b></summary>

<br>

- **Com a digital ligada:** entre por ela e troque a senha.
- **Celular sem digital:** na tela de bloqueio, **Sair do grupo neste celular** apaga os dados dele. Com um convite novo, as notas compartilhadas e as "Só eu" voltam; os blocos "Só neste celular" se perdem.
- **Celular fora de qualquer grupo:** **Apagar e tirar o bloqueio** apaga os blocos "Só neste celular" que tenham ficado nele.
- **Computador:** feche o app (ícone perto do relógio → **Sair**) e apague a pasta `%LOCALAPPDATA%\com.nossobloco.app\EBWebView`. As notas continuam; só as preferências do computador, como o tema, voltam ao padrão.

</details>

## 📲 Instalação e primeiro uso

> [!NOTE]
> Ainda não há versão pronta para baixar. Gere o instalador do Windows e o APK do Android seguindo o **[guia de compilação](docs/guia-de-compilacao.md)**.

1. **Instale no computador.** Rode o instalador `Nosso Bloco_1.0.0_x64-setup.exe`. Ele instala só para o seu usuário e não pede administrador.
2. **Instale nos celulares** (Android 8 ou mais novo). Com os celulares no mesmo Wi-Fi do computador, rode `npm run compartilhar-apk`, aponte a câmera do celular para o QR code que aparece no computador e toque em **Baixar o app**.
3. **Crie o grupo**, no computador: abra o Nosso Bloco, escolha **Criar um grupo neste computador** e digite o seu nome.
4. **Convide cada aparelho**, no computador: clique em **Convidar alguém**. Para outra pessoa, escolha **Pessoa nova** e digite o nome dela; para um celular seu, escolha o seu nome. Depois clique em **Gerar convite**.
5. **Entre pelo celular:** abra o app, toque em **Ler QR code** e aponte para a tela do computador.

Cada convite serve para um aparelho só: repita os passos 4 e 5 para cada celular. Sem câmera? A janela do convite tem um código para copiar e mandar para o celular.

<p align="center">
  <img src="docs/img/pc-convite.png" width="720" alt="Janela Convidar alguém no computador, com o QR code do convite, os passos para o celular e o tempo de validade">
</p>

## 🔧 Desenvolvimento

**Requisitos:** Node.js 24+, Rust 1.91+ e Visual Studio Build Tools 2022 com C++. Para o Android, também Java 17, Android SDK e NDK 27. No Windows, este script instala o que faltar (menos o Node.js e o Android SDK):

```powershell
powershell -ExecutionPolicy Bypass -File scripts\setup-toolchain.ps1
```

| Comando | O que faz |
| --- | --- |
| `npm run dev` | Interface no navegador, com dados de exemplo: abra <http://localhost:1420/?mock=hub> |
| `npm test` | Testes da interface (Vitest) |
| `npm run typecheck` | Checagem de tipos do TypeScript |
| `npm run screens` | Capturas e checagens de tela em `screens/` (Playwright + Microsoft Edge) |
| `cargo test -p nosso-bloco-core` | Testes do núcleo: sincronização, pareamento, acesso e lixeira (rode dentro de `src-tauri/`) |
| `npm run tauri build` | Gera o instalador do Windows |
| `npm run tauri android build -- --apk --target aarch64` | Gera o APK do Android (precisa da chave de assinatura: veja o guia) |
| `npm run compartilhar-apk` | Serve o APK no Wi-Fi de casa, com um QR code |

**Modo de demonstração.** No navegador, o app troca o núcleo em Rust por uma simulação. Os parâmetros escolhem a situação:

| Parâmetro | Simula |
| --- | --- |
| `?mock=hub` | o computador central |
| `?mock=member` | um celular conectado |
| `?mock=offline` | um celular sem conexão |
| `?mock=new` | um aparelho ainda fora do grupo |
| `&mobile=1` | o layout de celular |
| `&live=1` | outra pessoa editando a lista do mercado e desenhando na "Planta da sala" |
| `&bio=0` | celular sem digital cadastrada (junto com `&mobile=1`) |
| `&bio=fail` | digital que nunca é reconhecida (junto com `&mobile=1`) |

Exemplo: <http://localhost:1420/?mock=member&mobile=1&live=1>

Para gerar os apps, criar a chave de assinatura e publicar atualizações, veja o **[guia de compilação](docs/guia-de-compilacao.md)**.

## 📁 Estrutura do projeto

```text
.
├── src/                       Interface em React + TypeScript
│   ├── components/            Telas: lista, editor, desenho, ajustes, bloqueio, convites…
│   ├── lib/                   Desenho, bloqueio, ponte com o núcleo e simulação do navegador
│   └── state/                 Estado do app
├── src-tauri/
│   ├── src/                   App Tauri: comandos e ícone perto do relógio
│   ├── core/                  Núcleo em Rust: SQLite, documentos Yjs (yrs), rede iroh e regras de acesso
│   ├── capabilities/          Permissões do app no computador e no celular
│   ├── gen/android/           Projeto Android, já com os ajustes
│   └── tauri.conf.json        Nome, versão e janela do app
├── scripts/
│   ├── setup-toolchain.ps1    Prepara o Windows para compilar
│   ├── compartilhar-apk.mjs   Serve o APK no Wi-Fi, com um QR code
│   ├── screens.mjs            Capturas e checagens de tela
│   └── gen-yjs-fixtures.mjs   Gera os testes de compatibilidade entre Yjs e yrs
└── docs/
    ├── guia-de-compilacao.md  Como gerar, instalar e atualizar os apps
    └── img/                   Imagens deste README
```

## 💾 Onde ficam os dados

| Onde | O que fica guardado |
| --- | --- |
| **Computador**: `%APPDATA%\com.nossobloco.app\nosso-bloco.db` | Todas as notas e a chave da central |
| **Celulares** | Uma cópia de tudo o que cada um pode ver. É por isso que leem sem conexão |
| **Janela do app** (no computador, `%LOCALAPPDATA%\com.nossobloco.app\EBWebView`) | Preferências e a impressão da senha do bloqueio |

> [!TIP]
> Para fazer backup, feche o app no computador (ícone perto do relógio → **Sair**) e copie o arquivo `nosso-bloco.db`. Guarde a cópia em lugar seguro: ela contém a chave da central.

## 🧰 Tecnologias

| Parte | Tecnologia |
| --- | --- |
| App para Windows e Android | [Tauri 2](https://tauri.app) |
| Interface | [React 19](https://react.dev), TypeScript e [Vite](https://vite.dev) |
| Editor de texto | [TipTap 3](https://tiptap.dev) (ProseMirror) |
| Edição ao mesmo tempo | [Yjs](https://github.com/yjs/yjs) na interface e [yrs](https://github.com/y-crdt/y-crdt) no núcleo |
| Rede | [iroh](https://github.com/n0-computer/iroh) (QUIC + TLS 1.3) |
| Banco de dados | SQLite, pelo [rusqlite](https://github.com/rusqlite/rusqlite) |
| Desenho | [perfect-freehand](https://github.com/steveruizok/perfect-freehand) |
| Ícones | [Lucide](https://lucide.dev) |
| QR code | [node-qrcode](https://github.com/soldair/node-qrcode) |
| Testes | [Vitest](https://vitest.dev), [Playwright](https://playwright.dev) e `cargo test` |

---

<div align="center">
<sub>Feito para a família anotar junto, sem nuvem e sem conta.</sub>
</div>
