# Prumofy

Mostra o lucro e o ROI reais das suas campanhas, juntando vendas da Cakto, Kiwify e Hotmart com os gastos da Meta, e pausa campanhas.

## Testar no seu computador

1. Instale o Node.js (versão LTS) em https://nodejs.org.
2. Extraia o zip inteiro para uma pasta.
3. No Windows, abra `Iniciar no Windows.bat`. No Mac, abra `Iniciar no Mac.command`.
4. Em **Conexões**, conecte ao menos um checkout (Cakto, Kiwify ou Hotmart) e a Meta.

Nesse modo o painel só abre no próprio computador e não pede senha. As chaves ficam criptografadas na pasta `data`. Não envie essa pasta para ninguém.

## Ver o painel vazio

Instale o Node.js 22.13 ou mais novo, abra a pasta no terminal e rode `npm run demo`. Depois acesse http://localhost:3000. O modo local abre sem login e sem preencher o painel com dados.

## Colocar no ar

Você precisa de uma VPS com Docker e de um domínio ou subdomínio. Na Hostinger, escolha um plano **VPS**, com a imagem do sistema que já traz Docker, e use o Terminal do painel da VPS.

1. No DNS do domínio, crie um registro A apontando para o IP da VPS.
2. Envie esta pasta para a VPS.
3. Rode `cp .env.example .env` e preencha `OWNER_LOGIN`, `ADMIN_PASSWORD`, `DOMAIN` e `PUBLIC_URL`.
4. Rode `docker compose up -d --build`.
5. Acesse `/entrar` com o usuário e a senha do administrador.

**Se a VPS já tem nginx**, use `docker compose -f docker-compose.vps.yml up -d --build` e o modelo `ops/nginx.conf`. O `docker-compose.yml` tentaria ocupar as portas 80 e 443.

O certificado HTTPS é criado sozinho. Hospedagem que apaga arquivos a cada publicação não serve, porque o banco fica em disco.

## Contas e administração

- **Um banco por cliente**, em `data/contas/`. O cadastro de usuários fica em `data/contas.db`.
- **Administrador:** `OWNER_LOGIN` e `ADMIN_PASSWORD` criam a conta na primeira partida. Ela vê, só para leitura, os resultados de todos os clientes e o ranking por ROI.
- **Cadastro público:** só abre com `SIGNUP_OPEN=1` e `LEGAL_READY=1`. Confirme `LEGAL_READY=1` apenas depois de preencher e revisar `public/termos.html` e `public/privacidade.html`. Reinicie depois de mudar.
- **Senha do administrador perdida:** ponha `OWNER_RESET=1`, reinicie, entre e apague a linha. Enquanto ela existir, a senha volta a cada partida.
- **Esqueci minha senha:** precisa de `RESEND_API_KEY` e `MAIL_FROM`. Sem isso, a opção fica desativada.

## Conectar a Cakto

1. No painel da Cakto, abra **Integrações > Cakto API > Criar Chave de API**.
2. Marque os escopos `orders`, `products` e `webhooks`. O `client_secret` aparece só uma vez.
3. No Prumofy, abra **Conexões**, cole as duas chaves e salve.
4. Clique em **Criar webhook na Cakto**. Se criar um produto novo depois, inclua-o no webhook pelo painel da Cakto. Mesmo sem isso, a venda entra na conferência de 10 em 10 minutos.

## Conectar a Meta

### Login simples para clientes

1. Em developers.facebook.com, crie um app do tipo Empresa com a **API de Marketing**, ligado ao seu Gerenciador de Negócios.
2. Configure o Facebook Login e cadastre `https://SEU-DOMINIO/auth/meta/callback` como URI OAuth válida.
3. Solicite `ads_read` e `ads_management`. Para clientes que não têm função no app, coloque-o em modo público e conclua a Análise do App e o acesso necessário à API de Marketing.
4. Preencha `META_APP_ID` e `META_APP_SECRET` no `.env`. Se usar uma configuração do Facebook Login for Business, preencha também `META_LOGIN_CONFIG_ID`.
5. Reinicie o Prumofy. O cliente passa a usar **Conectar com Facebook** e escolhe as contas de anúncios ao voltar.

O segredo do app nunca vai ao navegador. O servidor troca o código recebido por um token de maior duração e o guarda com a mesma criptografia usada pelos tokens manuais.

Na VPS, o administrador pode gravar as credenciais sem exibir o segredo no terminal com `sh ops/configure-meta-vps.sh APP_ID CONFIG_ID`. O script pede a chave secretamente, reinicia o contêiner e restaura o `.env` anterior se a reinicialização falhar.

### Alternativa manual

Em **Conexões > Meta > Conexão manual**, ainda é possível colar um token. Para uso interno, crie um usuário do sistema, atribua a ele o app e as contas de anúncios, gere um token com `ads_read` e `ads_management` e cole-o no Prumofy.

## Ligar a venda à campanha

1. Cole nos **Parâmetros de URL** de cada anúncio:

   `utm_source=FB&utm_campaign={{campaign.id}}&utm_medium={{adset.id}}&utm_content={{ad.id}}&utm_term={{placement}}`

2. Cole o script mostrado em **Conexões** na sua página de vendas.

UTMs no formato `nome|id` também funcionam, então dá para usar junto com outra ferramenta. Vendas sem UTM contam no total e aparecem como "Sem campanha identificada".

## Como o lucro é calculado

Lucro = o que você recebe da Cakto − seu imposto − custo de reembolsos − anúncios − imposto da Meta − despesas.

- **O que você recebe**: a sua comissão informada pela Cakto, já sem taxas, afiliados e coprodutores. Se você for coprodutor ou afiliado, informe seu e-mail nos ajustes.
- **Reembolso e chargeback**: saem do dia da venda original, para a campanha certa carregar a perda.
- **Em disputa**: fica fora do lucro até ser resolvido.
- **Imposto da Meta**: 13,83% sobre o gasto, ajustável. São 12,15% calculados por dentro: 100 ÷ 0,8785 = 113,83. Confira na sua fatura.
- **ROI**: lucro ÷ investimento (anúncios com imposto e, no total, também as despesas).
- **ROAS**: vendido ÷ gasto mostrado na Meta, sem imposto.
- **ROAS para empatar**: abaixo dele, há prejuízo (sem contar despesas gerais).

Parcelamento Inteligente da Cakto: pedidos com parte das parcelas paga ainda não entram no lucro.

## Pausa automática

As regras começam em "Só avisar". No modo "Pausar sozinho", elas param de agir se os dados estiverem atrasados, se mais de 20% das vendas estiverem sem campanha ou após 5 pausas no dia. Uma campanha que você reativou não é pausada de novo no mesmo dia.

## Marca

Os arquivos da logo estão na pasta `marca`: símbolo e logo completa, em versões para fundo escuro e claro.

## Manutenção

- **Backup**: `ops/backup.sh` copia todos os bancos e a `secret.key` e guarda 14 dias. Agende uma vez por dia e leve uma cópia para fora do servidor. Sem a chave, os tokens salvos não abrem.
- **Testes**: `npm test` roda tudo contra servidores falsos, sem tocar nas suas contas.
- **Privacidade**: nome, e-mail, telefone e CPF dos compradores não são guardados. Os tokens ficam criptografados.
- **API da Meta**: as versões vencem. Troque `META_VERSION` no `.env` quando a Meta avisar.
