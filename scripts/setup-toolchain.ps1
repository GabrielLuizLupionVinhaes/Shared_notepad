# Instala o que falta para compilar o Nosso Bloco neste Windows.
#
#   powershell -ExecutionPolicy Bypass -File scripts\setup-toolchain.ps1            (Windows + Android)
#   powershell -ExecutionPolicy Bypass -File scripts\setup-toolchain.ps1 -SoWindows (só o app do PC)
#
# Pode rodar de novo quantas vezes quiser: pula o que já estiver instalado.
# Só o Visual Studio Build Tools pede permissão de administrador (janela do Windows).

param([switch]$SoWindows)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

function Passo($texto) { Write-Host "`n== $texto" -ForegroundColor Cyan }
function Baixar($url, $destino) { Invoke-WebRequest -Uri $url -OutFile $destino -UseBasicParsing }

$downloads = Join-Path $env:TEMP 'nosso-bloco-setup'
New-Item -ItemType Directory -Force $downloads | Out-Null

# 1. Rust ---------------------------------------------------------------------
$cargoBin = Join-Path $env:USERPROFILE '.cargo\bin'
if (-not (Test-Path (Join-Path $cargoBin 'cargo.exe'))) {
  Passo 'Instalando Rust (rustup, só para este usuário)'
  $rustup = Join-Path $downloads 'rustup-init.exe'
  Baixar 'https://static.rust-lang.org/rustup/dist/x86_64-pc-windows-msvc/rustup-init.exe' $rustup
  & $rustup -y --default-toolchain stable --profile minimal
}
$env:Path = "$cargoBin;$env:Path"
Passo 'Atualizando o Rust (precisa da versão 1.91 ou mais nova)'
rustup update stable
rustc --version

# 2. Compilador C++ (Visual Studio Build Tools) --------------------------------
$vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
$temVC = $false
if (Test-Path $vswhere) {
  $temVC = [bool](& $vswhere -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath)
}
if (-not $temVC) {
  Passo 'Instalando o Visual Studio Build Tools com C++ (o Windows vai pedir permissão)'
  winget install --id Microsoft.VisualStudio.2022.BuildTools -e --accept-package-agreements --accept-source-agreements `
    --override '--passive --wait --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended'
} else {
  Write-Host 'Visual Studio Build Tools com C++: já instalado.'
}

if ($SoWindows) {
  Write-Host "`nPronto para compilar o app do PC: npm run tauri build" -ForegroundColor Green
  return
}

# 3. Java 17 (sem administrador) -------------------------------------------------
$jdk = Join-Path $env:LOCALAPPDATA 'Programs\jdk-17'
if (-not (Test-Path (Join-Path $jdk 'bin\java.exe'))) {
  Passo 'Baixando o Java 17 (Microsoft OpenJDK)'
  $zip = Join-Path $downloads 'jdk17.zip'
  Baixar 'https://aka.ms/download-jdk/microsoft-jdk-17-windows-x64.zip' $zip
  $tmp = Join-Path $downloads 'jdk17'
  if (Test-Path $tmp) { Remove-Item $tmp -Recurse -Force }
  Expand-Archive $zip $tmp
  $pasta = Get-ChildItem $tmp -Directory | Select-Object -First 1
  New-Item -ItemType Directory -Force (Split-Path $jdk) | Out-Null
  Move-Item $pasta.FullName $jdk
}
[Environment]::SetEnvironmentVariable('JAVA_HOME', $jdk, 'User')
$env:JAVA_HOME = $jdk
$env:Path = "$jdk\bin;$env:Path"

# 4. Android SDK, NDK e plataformas ---------------------------------------------
$sdk = Join-Path $env:LOCALAPPDATA 'Android\Sdk'
$sdkmanager = Join-Path $sdk 'cmdline-tools\latest\bin\sdkmanager.bat'
if (-not (Test-Path $sdkmanager)) {
  throw "Não achei o Android SDK em $sdk. Instale o Android Studio (ou as command-line tools) e rode de novo."
}
[Environment]::SetEnvironmentVariable('ANDROID_HOME', $sdk, 'User')
$env:ANDROID_HOME = $sdk
Passo 'Aceitando licenças e instalando NDK e plataforma Android'
('y' + [Environment]::NewLine) * 20 | & $sdkmanager --licenses | Out-Null
& $sdkmanager 'platform-tools' 'platforms;android-35' 'build-tools;35.0.0' 'ndk;27.2.12479018'
$ndk = Get-ChildItem (Join-Path $sdk 'ndk') -Directory | Sort-Object Name -Descending | Select-Object -First 1
[Environment]::SetEnvironmentVariable('NDK_HOME', $ndk.FullName, 'User')
$env:NDK_HOME = $ndk.FullName

# 5. Alvos Rust do Android -------------------------------------------------------
Passo 'Adicionando os alvos do Rust para Android'
rustup target add aarch64-linux-android armv7-linux-androideabi i686-linux-android x86_64-linux-android

Write-Host "`nTudo pronto. Feche e abra o terminal para valerem JAVA_HOME, ANDROID_HOME e NDK_HOME." -ForegroundColor Green
