# SmartCart

Aplicação de listas de compras, carrinho, histórico de NFC-e e comparação de preços.

## Executar localmente

Instale as dependências com `npm install` e a dependência Python para leitura de NFC-e:

```sh
python3 -m pip install -r server/requirements.txt
```

Em dois terminais, inicie a API e o frontend:

```sh
npm run server
npm run dev
```

A interface fica em `http://localhost:5173`. A API usa `http://127.0.0.1:3001` e o SQLite é criado em `server/data/smartcart.sqlite` na primeira inicialização.

Crie uma conta na tela inicial. As senhas são armazenadas com hash scrypt; a sessão usa cookie `HttpOnly`.

## Persistência e privacidade

- Contas, listas e recibos pertencem ao usuário autenticado.
- EANs, mercados e preços observados são compartilhados como histórico de comparação. A API não retorna o identificador do usuário que registrou cada preço.
- Ao confirmar uma leitura com permissão de localização, a coordenada da filial é associada ao mercado para buscas próximas. Sem permissão, o preço é salvo sem localização e não entra na comparação geográfica.
- A busca próxima usa observações reais dos usuários dos últimos 30 dias; preços de demonstração não participam dela. A lista mostra cobertura, data e quantidade de leituras por produto.
- O banco é SQLite local. Configure `DATABASE_PATH` para escolher outro arquivo.
- Em produção, configure `SESSION_SECRET` com um segredo aleatório forte, `NODE_ENV=production` e HTTPS. O backend se recusa a iniciar em produção sem `SESSION_SECRET`.
- O diretório `server/data/` é ignorado pelo Git; faça backup separado do arquivo SQLite.

## API principal

- `POST /api/auth/register`, `POST /api/auth/login`, `POST /api/auth/logout`
- `GET /api/bootstrap`: produtos, listas e recibos do usuário
- `/api/lists`: criar, atualizar e excluir listas e itens
- `POST /api/scans/barcode`: registra preço observado ao ler EAN
- `POST /api/scans/nfce/pdf`: extrai uma prévia dos itens de um PDF de consulta NFC-e
- `POST /api/scans/nfce`: persiste recibo e preços dos itens importados
- `POST /api/receipts/checkout`: salva uma compra do carrinho
- `POST /api/nearby-prices`: compara uma lista com lojas geolocalizadas que tenham preços recentes no raio escolhido
- `GET /api/products/:ean/prices`: histórico e resumo para comparação

O scanner de produtos já pode abrir a câmera do navegador e ler EAN usando ZXing. Depois, o usuário fotografa a etiqueta da gôndola; o OCR em português sugere preços e exige confirmação antes de gravar a observação. A câmera exige permissão do navegador e origem segura (localhost ou HTTPS); o modelo de OCR pode ser baixado na primeira leitura.

O leitor de QR da NFC-e usa a câmera ZXing e mostra a chave e o endereço de consulta. No modo NFC-e, o usuário também pode enviar o PDF detalhado da consulta: o backend usa Python e pypdf para extrair os itens, quantidades, códigos internos e preços para revisão antes de salvar. O PDF precisa conter texto selecionável; notas digitalizadas como imagem não são lidas por esse parser. Códigos internos impressos pela loja ficam no recibo e não são tratados como EAN para comparação entre mercados.

## Estrutura do projeto

- `src/App.jsx`: componente raiz e fluxos da interface.
- `src/services/api.js`: chamadas HTTP para o backend.
- `src/data/mockData.js`: catálogo e cenários demonstrativos, usados para inicializar o catálogo local.
- `src/domain/pricing.js`: análise e classificação de preços.
- `server/index.js`: API REST, autenticação e persistência SQLite.
- `server/parse_nfce_pdf.py`: extrator de PDF de NFC-e em texto selecionável.
- A tabela `stores` mantém as filiais detectadas; observações do mesmo nome a até 300 m são associadas à mesma filial.
- `server/data/`: arquivo local do banco, não versionado.

## Próxima etapa de evolução

Separar a interface por funcionalidade e, depois, recriá-la em Flutter usando os mesmos contratos da API. Para um serviço de produção com muitos usuários, avaliar PostgreSQL gerenciado, backups automatizados, limites de requisição e implantação HTTPS.
