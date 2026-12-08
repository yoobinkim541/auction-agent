# 법원경매 분석 서비스 — 신규 ML 가설 리서치 메모 (2018–2026)

작성일 2026-12-08 · 범위: 문헌 조사와 가설 설계만 한다. 코드·저장소 변경은 없다.
평가 기준선: 낙찰가율 holdout MAE 0.056(규칙 0.111), 매각 여부 AUC 0.89, 좋은 물건 AUC 0.94 / AP 0.45, AVM MdAPE 아파트 4.1% · 오피스텔 5.2% · 연립다세대 13.7%.

## 0. 먼저 읽을 것: 근거의 품질

- 아래 논문의 개선 폭은 거의 전부 무작위 분할(random split)로 측정됐다. 시간 분할로 측정한 논문은 TabReD뿐이다. TabReD는 시간 분할을 쓰면 모델 순위가 바뀐다고 보고한다(arXiv 2406.19380). 사용자의 엄격한 시간 분할에서는 이 개선 폭의 일부만 남는다고 보는 것이 맞다.
- 이미지·텍스트 개선 폭이 큰 논문(Hossain 2026: RMSE 0.294→0.125)은 구조화 기준선이 약하고 분할이 무작위다. 상한선으로만 읽는다.
- 라벨 수가 작다(낙찰 약 7.7천). 이미 거절된 항목(지역 유동성, 모멘텀, 분산, 동일일 공급, 감정가 vs 지구 중앙값, 회차·요일, GBDT 계열·TabPFN v2·MLP·랭크 앙상블, 최신성 가중, 단조 제약, 분위회귀→P(마진))과 같은 이유로 "일관된 이득 없음"이 다시 나올 위험이 크다. 그래서 모든 가설에 합격선을 둔다: **롤링 시간 창의 70% 이상에서 기준선보다 낫고, 월 단위 짝지은 부트스트랩 95% 구간이 0을 제외해야 채택**한다.
- 승인된 수치 중 "[추정]"은 근거 논문의 수치를 사용자 상황에 맞춰 내가 낮춰 잡은 값이다. 측정값이 아니다.
- 확인하지 못한 것: 2018년 이후 부동산 경매의 승자의 저주(winner's curse)나 응찰자 수를 직접 다룬 ML 논문은 찾지 못했다. 대신 (a) 한국 해도닉 연구(화성시 2024: 응찰자 수는 매각가율에 +, 유찰횟수·점유형태는 −), (b) 중국 압류 경매의 반복경매 구조 추정(Deng & Zhou 2025), (c) 노르웨이 주택 경매의 경쟁도 연구(Anundsen 외 2022)를 간접 근거로 쓴다.

## 1. 가설

### H1. 한국어 비고·점유 텍스트 임베딩의 OOF 점수 추가
- (a) 주장: 물건비고·매각명세 비고·임차/점유 현황 텍스트를 임베딩한 뒤 시간 분할 OOF로 학습한 1~수 개 점수(또는 PCA 16~32차원)를 더하면, 매각 여부 AUC가 오르고 낙찰가율 MAE가 내려간다.
- (b) 근거
  - Hasan 외 2024 (arXiv 2409.05335): 멜버른 52,851건, 텍스트(SBERT)만 더해도 GBDT MAE 3~6% 감소, 이미지는 5~9% 감소, 둘 다는 LGBM MAE 0.127→0.112(−11.8%). 무작위 분할.
  - Kasneci & Kasneci 2024 (arXiv 2411.01645): LLM 임베딩을 XGBoost/CatBoost/RF 특징으로 넣으면 표본·특징이 적은 데이터에서 개선되는 경우가 많다고 보고. 분류 문제, 부동산 아님.
  - Mráz 외 2025 (arXiv 2507.07829): 텍스트 열이 있는 표 데이터에서 텍스트를 일반 표 파이프라인에 넣는 간단한 방법들을 비교하는 벤치마크. 텍스트 이득은 데이터에 따라 크게 다르다는 점을 확인하는 용도.
  - Baur 외 2023, Expert Systems with Applications 213:119147: 매물 설명문을 쓰는 ML 평가모델. 초록 수준만 확인했고 개선 폭은 읽지 못했다.
- (c) 데이터·설계: 입력은 경매 공고 시점에 이미 공개된 텍스트만 쓴다(결과 반영 후 갱신된 비고는 누출). 임베딩 → 학습 구간 안에서만 시간 순서 5-fold OOF 릿지/로지스틱 → 점수 1~3개를 GBDT에 추가. 반드시 비교할 기준선 두 개: ① 키워드 정규식 플래그(유치권, 지분, 대지권미등기, 위반건축물, 선순위 임차인 등), ② TF-IDF + 로지스틱 OOF 점수. 임베딩이 이 둘보다 낫지 않으면 폐기한다.
- (d) 기대 이득 [추정]: 매각 여부 AUC +0.005~0.02, 낙찰가율 MAE 0.056→0.054~0.055. 위험: 기존 임차인·권리 플래그가 텍스트 정보를 이미 대부분 담고 있을 가능성. 1024차원을 그대로 GBDT에 넣으면 7.7천 라벨에서 과적합한다. 비고 문구 템플릿이 법원별로 달라 법원 식별자로 작동할 위험도 있다.
- (e) GPU: 약 4만 건 짧은 문장은 KURE-v1(bge-m3 기반, 1024차원, 8192토큰)으로 fp16 몇 분 [추정]. Qwen3-Embedding은 0.6B/4B/8B가 있으나(arXiv 2506.05176) 8B bf16은 16GB에 빠듯하므로 4B 이하를 쓴다.

### H2. 회차 이력을 이산시간 위험(hazard) 모델로 재정식화
- (a) 주장: 사건별 "회차" 단위의 사람-기간(person-period) 로지스틱/GBDT로 "k회차에 낙찰될 조건부 확률"을 학습하면, 기존 단일 회차 이진 분류보다 회차별 보정(Brier/ECE)과 AP가 개선되고 "몇 회차에 팔릴지"를 한 모델로 낸다.
- (b) 근거
  - Gensheimer & Narasimhan 2018/2019 (arXiv 1805.00917): 확률적 경사하강으로 학습하는 이산시간 생존 모델(Nnet-survival).
  - Kvamme & Borgan 2019/2021 (arXiv 1910.06724): 위험률(hazard) 모수화가 확률질량 모수화보다 약간 낫고, 분위수 기반 이산화가 작은 데이터에서 균등 간격보다 낫다. PC-Hazard가 경쟁력 있음.
  - Deng & Zhou 2025 (Recurring Auctions with Costly Entry): 중국 푸젠성 압류주택 경매 2017–2019. 최대 3회 연속 경매, 첫 경매 유찰률 38%, 모든 후속 경매 후에도 미낙찰 7%. 회차 간 연결을 무시하면 낙찰가·응찰자 수 예측이 나빠진다(순환 모델이 표본 내외 낙찰가·응찰자 수를 더 잘 맞춤). 이전 회차 유찰 자체가 정보라는 근거.
  - Opendoor 2019 블로그(논문 아님): 매물-일 단위로 펼쳐 이진 분류하면 검열(censoring) 편향을 피하고 시간가변 특징을 넣기 쉽다.
  - Wiegrebe 외 2024 (arXiv 2305.14961): 딥 생존 분석 리뷰.
- (c) 설계: 사건×회차 행으로 펼친다. 특징: 회차 번호, 누적 저감 비율, 직전 회차와의 일수, 현재 최저가/AVM 비율 등. 사건이 취하·정지·변경으로 종료되면 경쟁위험(competing risk)이므로 따로 라벨링한다. 시간 분할에서 컷오프 시점에 결과가 확정되지 않은 사건은 검열로 처리한다. 평가는 회차별 보정곡선과 AP, P(k회차 이내 낙찰)의 로그손실.
- (d) 기대 이득 [추정]: AUC는 +0~0.01로 작지만 보정은 개선 여지가 큼(ECE −5~15% 상대). 위험: "회차+요일"이 이미 거절됐으므로, 새로운 것은 정식화(검열 처리와 누적 확률)이지 특징이 아니다. 취하·정지 때문에 검열이 비무작위일 수 있다.
- (e) GPU: 불필요(CPU). 행 수는 약 3.7만 사건 × 평균 2~3회차.

### H3. 좌표 기반 시점 일치(point-in-time) 인근 사례 특징 — 연립다세대 우선
- (a) 주장: 위경도/PNU 기반 최근접 K건의 과거 거래 단가(거리·시간 가중 중앙값, 동일 건물 직전 거래, 인근 잔차 평균)를 특징으로 추가하면 연립다세대 MdAPE가 내려가고 아파트·오피스텔에서는 거의 변하지 않는다.
- (b) 근거
  - Hu, Chun & Griffith 2022, Transactions in GIS 26(5):2123–2144: 공간 자기상관을 대리 변수로 랜덤포레스트에 넣으면 예측이 개선(Fairfax County). 초록에서 개선 확인, 크기는 읽지 못함.
  - Chen 2026 (ISPRS Int. J. Geo-Inf. 15(1):46): 공간 명시 KNN(λ=0.7, K=6)이 MAE 32,571 vs KNN 43,984 vs 선형 56,782, 잔차 Moran's I 0.255→0.025. GBDT 비교가 없어 약한 근거.
  - Geerts 외 2025 (Int. J. Data Sci. Anal. 20:3563–3593): 6개 데이터셋에서 GNN은 LightGBM·CatBoost를 이기지 못했고, 그래프 구성에서는 kNN 그래프가 가장 좋다. 즉 GNN이 아니라 kNN 특징 쪽이 맞다는 근거.
  - Das 외 2020 (arXiv 2009.00254): 지리 임베딩(GSNE)이 어떤 회귀 모델에서도 일관되게 성능을 올린다고 보고.
- (c) 설계: 목표 거래일 이전에 계약된 거래만 이웃으로 쓴다(신고 지연을 반영해 계약일+신고 지연 이후). 학습 행에도 같은 규칙을 적용하고 자기 자신은 제외. 반경 200m/500m/1km × 최근 6/12개월 3~6개 특징. 검증은 시간 분할과 공간 블록 교차검증을 모두 쓴다.
- (d) 기대 이득 [추정]: 연립다세대 MdAPE 13.7%→12.0~13.0%(상대 −5~12%), 아파트·오피스텔은 3% 이하. 위험: 현재 "가장 가까운 비교 중앙값"이 이미 상대 목표로 쓰이고 있어 증분이 작을 수 있다. 신고 지연·미래 거래가 이웃에 섞이면 누출. 연립다세대는 이웃이 이질적(건물 상태 편차)이라 이웃 거리가 가까워도 가격이 다르다.
- (e) GPU: 불필요. BallTree/FAISS CPU, 46만 거래에서 분 단위.

### H4. 좌표의 다중 스케일 위치 인코딩과 회전 좌표
- (a) 주장: 좌표를 다중 스케일 사인/코사인(Space2Vec 방식)과 회전 좌표로 바꿔 신경망 구성원이나 GBDT에 넣으면 지역 경계 효과가 줄어 AVM 오차가 줄어든다.
- (b) 근거
  - Mai 외 2020, ICLR (arXiv 2003.00824): 다중 스케일 격자 셀 위치 인코딩이 RBF·MLP·타일 임베딩보다 위치 모델링에서 낫다. 부동산 가격 실험은 아님.
  - Geerts 외 2024 GeoRF (Data Min. Knowl. Discov. 38:3414–3448): 좌표용 비스듬한(oblique)·가우시안 분할이 축 평행 분할보다 낫다고 보고(주택 데이터 포함). 개선 폭은 읽지 못함.
  - Deng, Li & Wang 2025 GeoAggregator, AAAI 39(11):11572–11580: 지리 표 데이터용 트랜스포머. XGBoost 등과 비교해 거의 모든 데이터셋에서 1·2위.
- (c) 설계: 좌표를 [0.5, 1, 2, 5, 10, 20km] 주기의 sin/cos로 확장하거나 GBDT에 30°/45°/60° 회전 좌표 추가. 같은 시간 분할에서 H3와 별도로, 그리고 합쳐서 평가한다.
- (d) 기대 이득 [추정]: MdAPE 상대 −1~3%. 위험: 위치 식별자로 쓰여 암기. H3와 정보가 겹친다. 그래서 H3 뒤에 한다.
- (e) GPU: MLP/TabM 구성원은 분 단위.

### H5. 사진 임베딩(DINOv2/SigLIP)의 "상태 점수" → 좋은 물건·낙찰가율 잔차
- (a) 주장: 현황조사·감정평가 사진의 DINOv2/SigLIP 임베딩을 평균 풀링해 AVM 잔차(log 낙찰가/AVM)를 예측하는 OOF 점수를 만들고 더하면, 좋은 물건 AP와 낙찰가율 MAE가 개선된다.
- (b) 근거
  - Hossain 외 2026 (arXiv 2611.01615): 호주 52,917건. LGBM RMSE/MAE 구조화 0.294/0.217 → +시각(CLIP+UMAP) 0.156/0.097 → +텍스트·시각 0.125/0.079(비지도 CLIP 프롬프트 분류 적용). 무작위 분할, 구조화 기준선 약함.
  - Hasan 외 2024: 이미지 단독 GBDT MAE 5~9% 감소.
  - Kostic & Jevremovic 2021 (arXiv 2107.07148): 이미지 특징 40개가 일부 메타데이터 예측변수보다 낫고 엔트로피가 가장 유용한 단일 특징. 이미지 분할이 매물 소요 기간에 중요.
  - Law, Paige & Russell 2019 (arXiv 1807.07155): 거리뷰·위성사진이 런던 주택가격 예측을 개선하고 보지 못한 구에서도 일반화.
  - Deng 2025 PLOS One 20(5):e0321951: 홍콩 22,888건. 상위 10개 중요 특징의 절반이 이미지 특징.
  - DINOv2 (arXiv 2304.07193): 미세조정 없는 범용 시각 특징. SigLIP (arXiv 2303.15343).
- (c) 설계: 사진당 임베딩 → 매물 단위 평균 → 학습 구간 안 시간순 OOF 릿지로 잔차 예측 → 점수 1~2개 추가. 단지/건물 그룹을 같은 접기에 묶어 사진이 단지 식별자로 쓰이는 것을 막는다. 사진이 외관 위주이고 실내가 드문지 먼저 표본 100장으로 확인한다.
- (d) 기대 이득 [추정]: 좋은 물건 AP +0.005~0.02, 낙찰가율 MAE 상대 −1~3%. 위험: 법원 경매 사진은 마켓 매물 사진과 달라 정보량이 낮을 수 있다. 사진 내 워터마크·촬영 시점 누출. 사진 수집·저장 비용이 가장 큼.
- (e) GPU: ViT-L 계열 20만 장 임베딩은 fp16에서 1~3시간(디스크·디코딩 병목 포함) [추정]. 16GB로 충분.

### H6. 건축물대장 속성
- (a) 주장: 위반건축물 표기, 지하/반지하, 승강기, 세대수, 주차대수, 사용승인연도, 구조를 특징으로 추가하면 연립다세대 AVM과 낙찰가율의 오차가 줄어든다.
- (b) 근거: 화성시 아파트 경매 매각가율 연구(부동산법학 28(3), 2024)가 주차비율·건축연도·전용면적·층을 결정요인으로 쓴다. 직접적인 ML 이득 수치는 확인하지 못했다. 즉 해도닉 근거이고 ML 개선 폭 근거는 약하다.
- (c) 설계: PNU로 대장 조인하고 거래/경매 시점 이후 갱신된 속성은 쓰지 않는다. 교차 검증은 시간 분할.
- (d) 기대 이득 [추정]: 연립다세대 MdAPE 상대 −3~8%. 위험: 조인 실패율, 점 시점 위반. 비용은 데이터 작업이 대부분.
- (e) GPU: 불필요.

### H7. TabM/RealMLP를 시간 분할 블렌드 구성원으로 추가
- (a) 주장: 이미 시험한 GBDT·TabPFN v2·평범한 MLP와 다른 TabM/RealMLP를 블렌드에 넣으면 낙찰가율 MAE가 소폭 개선된다.
- (b) 근거
  - Gorishniy 외 2025, TabM (ICLR, arXiv 2410.24210): MLP 기반이며 어텐션·검색 계열보다 강하다고 보고.
  - Holzmüller 외 2024, RealMLP (NeurIPS, arXiv 2407.04491): 1K~500K 표본 벤치마크에서 메타 튜닝된 기본값이 강함.
  - Erickson 외 2025, TabArena (arXiv 2506.16791): 모델 간 앙상블이 가장 좋고 작은 데이터에서는 기반 모델이 강함.
  - Rubachev 외 2024, TabReD (arXiv 2406.19380): 시간 분할에서는 MLP류와 GBDT가 가장 좋고 순위가 바뀐다.
- (c) 설계: 같은 롤링 분할에서 단독과 블렌드 둘 다 평가. 임베딩 특징(H1/H5)이 들어가면 신경망 쪽이 더 이득을 볼 수 있으므로 그 뒤에 재평가.
- (d) 기대 이득 [추정]: 블렌드 MAE 상대 −0.5~1.5%. 위험: 이전 거절들과 같은 "일관된 이득 없음". 기대치가 낮다.
- (e) GPU: 7.7천 행은 수 분, AVM 46만 행은 모델당 수십 분 [추정].

### H8. 검색형 모델(ModernNCA/TabR)을 학습된 비교사례 검색으로 — 연립다세대
- (a) 주장: 학습 행 검색에 기반한 모델이 연립다세대의 얇은 비교사례 문제에서 GBDT 특징보다 나을 수 있다.
- (b) 근거: TabR (Gorishniy 외 2024, ICLR, arXiv 2307.14338)는 GBDT 친화 벤치마크에서 GBDT를 능가. ModernNCA (Ye 외 2025, ICLR, arXiv 2407.03257)는 300개 데이터셋에서 CatBoost와 대등. 반면 TabReD는 시간 분할에서 검색 계열이 약하다고 보고하고, TabM 논문은 MLP가 검색 모델보다 강하다고 한다.
- (c) 설계: 연립다세대만 별도 학습, H3 특징과 정면 비교.
- (d) 기대 이득 [추정]: 0~3%. 성공 확률 낮음. 시간 이동에서 오히려 불리할 위험.
- (e) GPU: 수십 분.

### H9. Mondrian/공간 가중 conformal로 AVM 구간 보정
- (a) 주장: 유형×가격대×지역 군집별 또는 공간 가중 conformal 보정은 현재의 전역 conformal 80% 구간보다 군집별 커버리지 편차를 줄이고, 구간 폭은 거의 늘리지 않는다.
- (b) 근거
  - Hjort 외 2025 (Int. J. Data Sci. Anal., arXiv 2312.06531): 오슬로 데이터에서 공간 가중 비순응 점수로 보정하면 지역별 커버리지가 더 고르다.
  - Hjort 외 2024 (COPA, PMLR 230:366–386): 286개 자치체를 비순응 점수 분포로 군집화해 분위수를 공유하면, 특히 표본이 적은 자치체에서 커버리지 격차가 줄었다.
  - Hjort 2022 (COPA, PMLR 179:313–315): 오슬로 29,993건. CQR과 Mondrian CQR이 단순 split conformal보다 구간이 좁다.
  - Romano 외 2019, CQR (NeurIPS, arXiv 1905.03222); Gibbs 외 2025 (JRSS-B, arXiv 2305.12616): 군집별 조건부 커버리지 보장.
  - Gibbs & Candès 2021 (arXiv 2106.00170): 분포 이동 시 온라인 갱신(ACI).
- (c) 설계: 연립다세대·지방·고가를 포함한 세그먼트별 경험 커버리지(목표 80%)와 평균 폭을 비교. 시간 분할에서 ACI 갱신 여부를 비교.
- (d) 기대 이득 [추정]: 최악 세그먼트의 커버리지 오차를 크게 줄이는 것이 목표(정확도 개선이 아님). 위험: 세그먼트가 작으면 분위수 분산이 큼 → 군집화(Hjort 2024)로 해결. 시간이 지나며 보정이 어긋남 → ACI.
- (e) GPU: 불필요.

### H10. 입찰 상한(bid cap)을 conformal 위험 제어로 정하기
- (a) 주장: 점 예측에서 일정 마진을 빼는 규칙보다, conformal 하한과 위험 제어로 정한 입찰 상한이 같은 선택 수에서 실현 손실률을 낮춘다.
- (b) 근거: Angelopoulos 외 2022 Conformal Risk Control (arXiv 2208.02814), Lekeufack 외 2023 Conformal Decision Theory (arXiv 2310.05921; 의사결정을 직접 보정하며 i.i.d. 가정 불필요). 경매 할인과 수익은 Daminger & Wiersma (J. Real Estate Research 48(2), 2025; WIFO WP 675/2024): 베를린에서 압류 할인 20~50%, 경매 후 재거래 수익 차이가 크다. Davids 2025 (Real Estate Economics): 케이프타운 해도닉 할인 17.4%, 반복매매 43.4%. 이 두 논문은 "할인은 크지만 변동도 크다"는 맥락 근거다.
- (c) 설계: 보수적 시장가 하한(H9)에서 낙찰가를 빼 마진을 계산하는 의사결정 규칙을 만들고, 선택된 물건의 실현 손실률과 평균 순마진을 규칙 간 비교. 낙찰된 건만 마진이 관측되므로 hurdle(P(낙찰)×P(좋음|낙찰))와 함께 평가.
- (d) 기대 이득 [추정]: AUC 같은 순위 지표는 바뀌지 않는다. 선택군의 실현 손실률 개선이 목표. 위험: 낙찰 선택 편향, 정보 비대칭.
- (e) GPU: 불필요.

### H11. 응찰자 수를 보조 목표/OOF 특징으로
- (a) 주장: 과거 결과에서 응찰자 수를 계수 모델(Poisson/NB)로 예측하고 그 OOF 예측을 낙찰가율 모델의 특징으로 쓰면, 낙찰 7.7천 라벨만 쓸 때보다 MAE가 개선된다.
- (b) 근거
  - 화성시 아파트 경매 매각가율 결정요인 (부동산법학 28(3), 2024): 응찰자 수는 매각가율에 +, 유찰횟수·점유형태·금리는 −.
  - Kang 외 2020 (Sustainability 12(7):2899): 서울 아파트 경매 9,435건, 평균 응찰자 수 등을 입력으로 쓴 GA 모델 MAPE 8.86, 감정가 수준으로 6개 군집화 시 7.83(지역 25개 군집 8.70). 무작위 70/30 분할.
  - Anundsen 외 2022 (OsloMet WP 2022-1): 입찰 약 127만 건, 거래 약 19.6만 건. 경쟁이 심할수록 매도-호가 스프레드가 크다.
  - Deng & Zhou 2025: 진입 비용이 있는 반복경매에서 응찰자 수와 낙찰가는 구조적으로 연결.
- (c) 설계: 응찰자 수는 결과 시점에만 알려지므로 입력으로 쓰면 누출이다. 반드시 OOF 예측값만 사용. 유찰(응찰 0)을 포함한 약 3.7만 건 전체로 응찰자 수 모델을 학습하는 것이 포인트(낙찰 라벨은 7.7천뿐).
- (d) 기대 이득 [추정]: MAE 상대 −1~3%. 위험: 응찰자 수 모델이 같은 특징에서 나오므로 새 정보가 적다(보조 목표 이득은 라벨 수 차이에서만 나옴). 승자의 저주를 직접 모형화한 것은 아님.
- (e) GPU: 불필요.

### H12. 감정가 구간별 분리 모델(세그먼트 모델)
- (a) 주장: 감정가 구간별로 분리 학습(또는 구간 교호작용)하면 낙찰가율 오차가 개선된다.
- (b) 근거: Kang 외 2020: 감정가 수준 6개 군집이 MAPE 7.83으로, 군집 없음 8.86이나 지역 25개 군집 8.70보다 낫다(무작위 분할, GA 모델). 구간 분리가 지역 분리보다 낫다는 점이 근거. "감정가 vs 지구 중앙값" 특징은 이미 거절됐으므로 이것은 특징이 아닌 모델 분할이다.
- (c) 설계: 3~6개 분위수 구간, 소구간 라벨 부족을 막기 위해 전체 모델 예측을 입력으로 쓰는 2단계.
- (d) 기대 이득 [추정]: 0~3%. 위험: 작은 구간의 과적합. GBDT는 이미 분할을 학습하므로 증분이 작을 가능성이 높다.
- (e) GPU: 불필요. 1일.

## 2. 우선순위 표

점수 = (성공 확률 × 영향도 1~5) ÷ 노력(일). 모두 내 판단이며 측정값이 아니다.

| 순위 | 가설 | 주 지표 | 기대 이득 [추정] | 성공 확률 | 노력(일) | 점수 | GPU |
|---|---|---|---|---|---|---|---|
| 1 | H2 회차 hazard 재정식화 | 보정 ECE·AP | ECE −5~15% | 0.50 | 2 | 0.88 | 없음 |
| 1 | H9 Mondrian·공간 conformal | 세그먼트 커버리지 | 최악 군집 오차 축소 | 0.70 | 2 | 0.88 | 없음 |
| 3 | H3 시점 일치 공간 비교사례 | 연립다세대 MdAPE | 13.7→12.0~13.0% | 0.55 | 3 | 0.73 | 없음 |
| 4 | H1 한국어 텍스트 OOF 점수 | AUC, MAE | AUC +0.005~0.02 | 0.45 | 2.5 | 0.72 | 분 단위 |
| 5 | H11 응찰자 수 OOF 특징 | MAE | −1~3% | 0.40 | 2 | 0.60 | 없음 |
| 6 | H12 감정가 구간 모델 | MAE | 0~3% | 0.25 | 1 | 0.50 | 없음 |
| 7 | H6 건축물대장 속성 | 연립다세대 MdAPE | −3~8% | 0.50 | 3.5 | 0.43 | 없음 |
| 8 | H10 conformal 입찰 상한 | 실현 손실률 | 선택군 손실률 개선 | 0.40 | 3 | 0.40 | 없음 |
| 9 | H7 TabM/RealMLP 블렌드 | MAE | −0.5~1.5% | 0.30 | 2 | 0.30 | 분~시간 |
| 9 | H4 위치 인코딩 | MdAPE | −1~3% | 0.30 | 2 | 0.30 | 분 단위 |
| 11 | H5 사진 임베딩 | 좋은 물건 AP | +0.005~0.02 | 0.25 | 7 | 0.14 | 1~3시간 |
| 12 | H8 검색형 모델 | 연립다세대 MdAPE | 0~3% | 0.15 | 3 | 0.10 | 수십 분 |

**먼저 돌릴 4개: H2, H9, H3, H1.**
- H2와 H9는 CPU만으로 이틀이면 끝나고 기존 목표 구조를 바꾸지 않는다. H9는 정확도가 아니라 신뢰도(커버리지) 개선이라 성공 확률이 가장 높다.
- H3은 가장 약한 구간(연립다세대 13.7%)을 직접 겨냥하고, H1은 지금까지 한 번도 쓰이지 않은 정보원(텍스트)을 연다. 둘 다 점수는 H2/H9보다 낮지만 천장이 높다.
- 5번째는 H11. H1이 통과하면 H11과 H5(사진)를 H1의 OOF 점수 구조 그대로 확장한다.
- 순서 의존: H4는 H3 이후, H7/H8은 H1·H3 특징이 정해진 뒤.

## 3. 실험 규약 (모든 가설 공통)
1. 롤링 원점(rolling-origin) 분할. 학습 구간 → 검증 월 → 테스트 월. 임베딩·OOF 점수는 학습 구간 안에서만 만든다.
2. 기준선은 현 운영 모델과 동일한 분할·동일한 특징. 새 특징 하나만 더한다.
3. 합격선: 창의 70% 이상 개선 + 월 단위 짝지은 부트스트랩 95% 구간이 0 제외.
4. 임베딩 직접 투입 금지. 반드시 OOF 점수 또는 PCA 16~32차원으로 축소. 라벨 7.7천에서 1024차원은 과적합한다.
5. 누출 점검: 결과 반영 후 갱신된 텍스트·사진·대장, 신고 지연 전의 거래, 응찰자 수 실측값, 동일 사건의 다른 회차가 학습/검증에 걸치는 것.

## 4. 출처 장부 (확인한 논문·자료)

읽은 범위: 전문 = 본문 읽음, 초록 = 초록/요약만 읽음, 스니펫 = 검색 결과·목록 정보만 확인.

### 경매·압류
1. Kang et al. 2020, "Developing a Forecasting Model for Real Estate Auction Prices Using Artificial Intelligence", Sustainability 12(7):2899 — https://www.mdpi.com/2071-1050/12/7/2899 (전문)
2. Daminger & Wiersma 2025, "Bargain or Bust? Prices, Discounts, and Returns in Berlin's Real Estate Foreclosure Market", J. Real Estate Research 48(2) — https://www.tandfonline.com/doi/abs/10.1080/08965803.2025.2516889 ; WIFO WP 675/2024 https://www.wifo.ac.at/wp-content/uploads/upload-8272/wp_2024_675_.pdf (초록)
3. Davids 2025, "Home foreclosure discounts in auctions without reserve prices: Cape Town", Real Estate Economics — https://onlinelibrary.wiley.com/doi/10.1111/1540-6229.70057 (초록)
4. Deng & Zhou 2025, "Recurring Auctions with Costly Entry: Theory and Evidence" — https://www.shanglyudeng.com/assets/papers/Recurring_Auctions_v8_final_submission.pdf (초록·서론)
5. Anundsen, Benedictow, Larsen & Walbækken 2022, "Bidding behavior in housing auctions", OsloMet Housing Lab WP 2022-1 — https://housinglab.oslomet.no/wp-content/uploads/2022/04/BiddingWP.pdf (초록·서론)
6. 아파트 경매 매각가율 결정요인: 화성시를 중심으로, 부동산법학 28(3), 2024 — https://scholar.kyobobook.co.kr/article/detail/4010070148799 (초록)
7. 박태현 2022, 연세대 석사, "모델 스태킹을 이용한 주거용도 경매 물건의 낙찰가율 예측" — https://www.riss.kr/search/detail/DetailView.do?control_no=15808bfe519a6c95ffe0bdc3ef48d419&keyword=%EC%A2%8B%EC%9D%80%20%EB%AC%BC%EA%B1%B4&p_mat_type=be54d9b8bc7cdb09 (초록, 수치 없음)
8. 이진우·오세준 2023, 아파트 경매 낙찰가격 결정요인에 관한 연구, J. Real Estate Anal. 9(1):155–171 — https://www.ejrea.org/archive/view_article?pid=jrea-9-1-155 (서지만 확인, 결과 수치 미확인)

### 멀티모달·이미지·텍스트
9. Hasan et al. 2024, "A Multi-Modal Deep Learning Based Approach for House Price Prediction", arXiv 2409.05335 — https://arxiv.org/abs/2409.05335 (전문)
10. Hossain et al. 2026, "LLM-Enhanced Multimodal House Price Prediction using Structured, Textual, and Visual Features", arXiv 2611.01615 — https://arxiv.org/abs/2611.01615 (전문)
11. Kostic & Jevremovic 2021, "What Image Features Boost Housing Market Predictions?", arXiv 2107.07148 — https://arxiv.org/abs/2107.07148 (초록)
12. Law, Paige & Russell 2019, "Take a Look Around: Using Street View and Satellite Images to Estimate House Prices", arXiv 1807.07155 — https://arxiv.org/abs/1807.07155 (초록)
13. Deng 2025, "Real estate valuation with multi-source image fusion and enhanced machine learning pipeline", PLOS One 20(5):e0321951 — https://journals.plos.org/plosone/article?id=10.1371%2Fjournal.pone.0321951 (초록·데이터 절)
14. "Multimodal Machine Learning for Real Estate Appraisal: A Comprehensive Survey", arXiv 2503.22119, 2025 — https://arxiv.org/pdf/2503.22119 (서지)
15. Baur, Rosenfelder & Lutz 2023, "Automated real estate valuation with machine learning models using property descriptions", Expert Systems with Applications 213:119147 — https://www.sciencedirect.com/science/article/pii/S0957417422021650 (스니펫)
16. Kasneci & Kasneci 2024, "Enriching Tabular Data with Contextual LLM Embeddings", arXiv 2411.01645 — https://arxiv.org/abs/2411.01645 (초록)
17. Mráz et al. 2025, "Towards Benchmarking Foundation Models for Tabular Data With Text", arXiv 2507.07829 — https://arxiv.org/abs/2507.07829 (초록)
18. Arazi et al. 2025, "TabSTAR", arXiv 2505.18125 — https://arxiv.org/abs/2505.18125 (초록)
19. Kim, Grinsztajn & Varoquaux 2024, "CARTE", arXiv 2402.16785 — https://arxiv.org/abs/2402.16785 (초록)
20. Oquab et al. 2023, "DINOv2", arXiv 2304.07193 — https://arxiv.org/abs/2304.07193 (초록)
21. Zhai et al. 2023, "Sigmoid Loss for Language Image Pre-Training (SigLIP)", arXiv 2303.15343 — https://arxiv.org/abs/2303.15343 (초록)

### 한국어 텍스트 인코더
22. Chen et al. 2024, "M3-Embedding" (BGE-M3), arXiv 2402.03216 — https://arxiv.org/abs/2402.03216 (초록)
23. Wang et al. 2024, "Multilingual E5 Text Embeddings: A Technical Report", arXiv 2402.05672 — https://arxiv.org/abs/2402.05672 (초록)
24. KURE-v1 모델 카드 — https://huggingface.co/nlpai-lab/KURE-v1 (bge-m3 미세조정, 1024차원, 8192토큰, MIT) ; 논문 "KURE: Embedding Model for Korean-Specific Retrieval", KSC/HCLT 2025 https://www.koreascience.or.kr/article/CFKO202533761230731.pub (서지)
25. KoE5, HCLT 2024 — https://koreascience.kr/article/CFKO202404272001146.pub?&lang=en ; https://huggingface.co/nlpai-lab/KoE5 (모델 카드: multilingual-e5-large 미세조정, 512토큰)
26. Zhang et al. 2025, "Qwen3 Embedding", arXiv 2506.05176 — https://arxiv.org/abs/2506.05176 (초록)

### 공간
27. Geerts et al. 2025, "Graph neural networks for house price prediction: do or don't?", Int. J. Data Sci. Anal. 20:3563–3593 — https://link.springer.com/article/10.1007/s41060-024-00682-y (초록)
28. Geerts et al. 2024, "GeoRF: a geospatial random forest", Data Min. Knowl. Discov. 38:3414–3448 — https://link.springer.com/article/10.1007/s10618-024-01046-7 (초록)
29. Das et al. 2020, "Boosting House Price Predictions using Geo-Spatial Network Embedding", arXiv 2009.00254 — https://arxiv.org/abs/2009.00254 (초록)
30. Mai et al. 2020, "Multi-Scale Representation Learning for Spatial Feature Distributions using Grid Cells", ICLR, arXiv 2003.00824 — https://arxiv.org/abs/2003.00824 (초록)
31. Deng, Li & Wang 2025, "GeoAggregator", AAAI 39(11):11572–11580 — https://ojs.aaai.org/index.php/AAAI/article/view/33259 (초록)
32. Chen 2026, "A Machine Learning Approach Using Spatially Explicit K-Nearest Neighbors for House Price Predictions", ISPRS Int. J. Geo-Inf. 15(1):46 — https://www.mdpi.com/2220-9964/15/1/46 (본문 일부)
33. Hu, Chun & Griffith 2022, "Incorporating spatial autocorrelation into house sale price prediction using random forest model", Transactions in GIS 26(5):2123–2144 — https://onlinelibrary.wiley.com/doi/abs/10.1111/tgis.12931 (초록 일부)

### 표 데이터 딥러닝
34. Gorishniy et al. 2025, "TabM", ICLR, arXiv 2410.24210 — https://arxiv.org/abs/2410.24210
35. Gorishniy et al. 2024, "TabR", ICLR, arXiv 2307.14338 — https://arxiv.org/abs/2307.14338
36. Ye et al. 2025, "ModernNCA", ICLR, arXiv 2407.03257 — https://arxiv.org/abs/2407.03257
37. Holzmüller et al. 2024, "RealMLP", NeurIPS, arXiv 2407.04491 — https://arxiv.org/abs/2407.04491
38. Qu et al. 2025, "TabICL", ICML, arXiv 2502.05564 — https://arxiv.org/abs/2502.05564
39. Hollmann et al. 2025, "TabPFN v2", Nature — https://www.nature.com/articles/s41586-024-08328-6
40. Rubachev et al. 2024, "TabReD", arXiv 2406.19380 — https://arxiv.org/abs/2406.19380
41. Erickson et al. 2025, "TabArena", NeurIPS D&B, arXiv 2506.16791 — https://arxiv.org/abs/2506.16791
(34~41은 초록 수준에서 확인했다.)

### 생존·위험률
42. Gensheimer & Narasimhan 2019, "A Scalable Discrete-Time Survival Model for Neural Networks", PeerJ, arXiv 1805.00917 — https://arxiv.org/abs/1805.00917
43. Kvamme & Borgan 2021, "Continuous and Discrete-Time Survival Prediction with Neural Networks", Lifetime Data Analysis, arXiv 1910.06724 — https://arxiv.org/abs/1910.06724
44. Wiegrebe et al. 2024, "Deep Learning for Survival Analysis: A Review", Artif. Intell. Rev., arXiv 2305.14961 — https://arxiv.org/abs/2305.14961
45. Opendoor 2019, "Liquidity modeling in real estate using survival analysis" (블로그, 논문 아님) — https://www.opendoor.com/articles/liquidity-modeling-real-estate-survival-analysis (전문)

### 불확실성
46. Romano, Patterson & Candès 2019, "Conformalized Quantile Regression", NeurIPS, arXiv 1905.03222 — https://arxiv.org/abs/1905.03222
47. Hjort et al. 2025, "Uncertainty quantification in automated valuation models with spatially weighted conformal prediction", Int. J. Data Sci. Anal., arXiv 2312.06531 — https://arxiv.org/abs/2312.06531 (초록)
48. Hjort et al. 2024, "Clustered Conformal Prediction for the Housing Market", COPA, PMLR 230:366–386 — https://proceedings.mlr.press/v230/hjort24a.html (초록)
49. Hjort 2022, "House Price Prediction with Confidence: Empirical Results from the Norwegian Market", COPA, PMLR 179:313–315 — https://proceedings.mlr.press/v179/hjort22a.html (초록)
50. Gibbs, Cherian & Candès 2025, "Conformal Prediction with Conditional Guarantees", JRSS-B, arXiv 2305.12616 — https://arxiv.org/abs/2305.12616 (초록)
51. Gibbs & Candès 2021, "Adaptive Conformal Inference Under Distribution Shift", arXiv 2106.00170 — https://arxiv.org/abs/2106.00170 (초록)
52. Angelopoulos et al. 2022, "Conformal Risk Control", arXiv 2208.02814 — https://arxiv.org/abs/2208.02814 (초록)
53. Lekeufack et al. 2023, "Conformal Decision Theory", arXiv 2310.05921 — https://arxiv.org/abs/2310.05921 (초록)

## 5. 남은 공백
- 경매 낙찰가에서 승자의 저주·응찰자 수를 직접 다룬 2018년 이후 ML 논문: 못 찾음.
- 연립다세대(빌라) 가격 예측에 이미지·텍스트·공간 특징을 쓴 한국 논문: 확인 못 함. KCI 페이지는 이 환경에서 직접 열리지 않았다(HTTP 400).
- 시간 분할로 이미지·텍스트 이득을 잰 부동산 논문: 확인 못 함. 이득 크기는 위 가설의 [추정]을 그대로 믿지 말고 H1/H3으로 먼저 측정해 보정해야 한다.
- Daminger & Wiersma, Davids의 본문 수치와 이진우·오세준(2023) 결과, Hu 외(2022) 개선 폭은 확인하지 못했다.
