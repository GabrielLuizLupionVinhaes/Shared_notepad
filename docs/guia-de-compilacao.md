# Guia de compilação

Como gerar, a partir deste repositório, o app do computador (Windows) e o APK do Android, e como instalar nos celulares.

← [Voltar ao README](../README.md)

---

## 1. Preparar o computador (uma vez)

| O que | Versão |
| --- | --- |
| Node.js | 24 ou mais novo |
| Rust | 1.91 ou mais novo |
| Visual Studio Build Tools | 2022, com a carga de trabalho de C++ |
| Java (só para o Android) | 17 |
| Android SDK e NDK (só para o Android) | plataforma 35 ou mais nova, NDK 27 |

O script abaixo instala o que faltar e pula o que já existe:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\setup-toolchain.ps1
```

- Ele instala o Rust, o Visual Studio Build Tools com C++, o Java 17, o NDK do Android e os alvos do Rust para Android.
- Só o Visual Studio Build Tools pede permissão de administrador (janela do Windows).
- O Node.js não vem no script: instale antes, pelo [nodejs.org](https://nodejs.org).
- O Android SDK também precisa existir antes, em `%LOCALAPPDATA%\Android\Sdk` (pelo Android Studio ou pelas *command-line tools*).
- Para preparar só o app do computador, use `-SoWindows`.
- No fim, feche e abra o terminal para valerem `JAVA_HOME`, `ANDROID_HOME` e `NDK_HOME`.

## 2. App do computador (Windows)

```powershell
npm install
npm run tauri build
```

O instalador fica em `src-tauri\target\release\bundle\nsis\Nosso Bloco_<versão>_x64-setup.exe`. Ele instala só para o seu usuário, em `%LOCALAPPDATA%\Nosso Bloco`, e não pede administrador.

## 3. App do Android (APK)

O projeto Android já está no repositório, em `src-tauri/gen/android`, com estes ajustes:

- permissões `ACCESS_NETWORK_STATE` e `ACCESS_WIFI_STATE`;
- `android:windowSoftInputMode="adjustResize"`, para o teclado não cobrir a barra de formatação;
- a miniatura na tela de apps recentes não mostra as notas (Android 13 ou mais novo);
- assinatura da versão final lida de `keystore.properties`.

### 3.1 Criar a chave de assinatura (uma vez)

```powershell
keytool -genkeypair -v -keystore $env:USERPROFILE\nosso-bloco.jks -storetype PKCS12 -keyalg RSA -keysize 2048 -validity 10000 -alias nossobloco
```

Depois crie o arquivo `src-tauri/gen/android/keystore.properties`:

```properties
password=a-senha-que-voce-escolheu
keyAlias=nossobloco
storeFile=C:/Users/SEU_USUARIO/nosso-bloco.jks
```

> [!IMPORTANT]
> Guarde a chave (`.jks`) e a senha em lugar seguro. Os celulares só aceitam atualizações assinadas com a **mesma chave**. Os dois arquivos ficam fora do Git (estão no `.gitignore`). Sem o `keystore.properties`, nenhum build do Android funciona, nem o de teste.

### 3.2 Gerar o APK

```powershell
npm run tauri android build -- --apk --target aarch64
```

O APK fica em `src-tauri/gen/android/app/build/outputs/apk/universal/release/app-universal-release.apk`. Ele roda do Android 8 em diante, em celulares de 64 bits (todos os modelos dos últimos anos).

A digital usa o plugin oficial `tauri-plugin-biometric`, que já declara a permissão `USE_BIOMETRIC`. A digital de verdade só dá para testar no APK instalado; no navegador (`npm run dev`), uma janela de simulação faz o papel dela.

### 3.3 Instalar nos celulares

Com os celulares no mesmo Wi-Fi do computador:

```powershell
npm run compartilhar-apk
```

1. O computador abre uma página com um QR code.
2. No celular, aponte a câmera para o QR code e toque em **Baixar o app**.
3. Abra o arquivo baixado. Se o Android pedir, permita **instalar apps desconhecidos** para o navegador.
4. Se o Play Protect avisar que não conhece o app, toque em **Instalar mesmo assim** (às vezes fica em *Mais detalhes*).

Ctrl + C encerra o link. O Windows precisa deixar a porta **8765** receber conexões da rede de casa: na primeira vez, libere quando ele perguntar. Se o celular não abrir a página (alguns roteadores isolam os aparelhos do Wi-Fi), passe o APK por cabo, Google Drive ou uma conversa.

<details>
<summary><strong>Se precisar recriar o projeto Android</strong> (<code>npm run tauri android init</code>)</summary>

Refaça os ajustes:

1. Em `src-tauri/gen/android/app/src/main/AndroidManifest.xml`:
   - acrescente `ACCESS_NETWORK_STATE` e `ACCESS_WIFI_STATE` às permissões;
   - na `<activity>`, coloque `android:windowSoftInputMode="adjustResize"`.
2. Em `src-tauri/gen/android/app/src/main/java/com/nossobloco/app/MainActivity.kt`, logo depois de `super.onCreate(savedInstanceState)`:

   ```kotlin
   if (Build.VERSION.SDK_INT >= 33) setRecentsScreenshotEnabled(false) // com import android.os.Build
   ```

   Em celular com Android anterior ao 13, a alternativa é `window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)`, que também bloqueia capturas de tela do app.
3. Configure a assinatura no `app/build.gradle.kts` lendo o `keystore.properties`, como em <https://v2.tauri.app/distribute/sign/android/>.

</details>

## 4. Atualizar o app

1. Aumente a `version` em `src-tauri/tauri.conf.json` (por exemplo, de `1.0.0` para `1.0.1`). O número de versão do Android cresce junto.
2. Gere de novo o instalador e o APK.
3. No computador, rode o instalador novo. Nos celulares, instale o APK novo por cima: as notas continuam.

## 5. Testes

| Comando | O que testa |
| --- | --- |
| `npm test` | Regras da interface (Vitest) |
| `npm run typecheck` | Tipos do TypeScript |
| `npm run screens` | Capturas e checagens de tela no navegador (Playwright + Microsoft Edge) |
| `cargo test -p nosso-bloco-core` (dentro de `src-tauri/`) | Núcleo: sincronização, pareamento, acesso e lixeira |
