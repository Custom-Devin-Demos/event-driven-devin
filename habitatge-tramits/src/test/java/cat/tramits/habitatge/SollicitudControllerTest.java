package cat.tramits.habitatge;

import cat.tramits.habitatge.data.SollicitudRepository;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;

import java.time.LocalDate;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@SpringBootTest
@AutoConfigureMockMvc
class SollicitudControllerTest {

    private static final String URL = "/api/tramits/HAB020SOL2/enviament";

    @Autowired
    private MockMvc mvc;

    @Autowired
    private SollicitudRepository repository;

    @BeforeEach
    void buidar() {
        repository.buidar();
    }

    private static String sollicitud(String identificacio, LocalDate naixement) {
        return """
            {"solicitant":{%s,"nom":"Laia","primerCognom":"Prova","segonCognom":"Sintètica",
              "dataNaixement":"%s","correu":"laia.prova@example.test","telefon":"600000000"},
             "habitatge":{"adreca":"Carrer de Prova, 1, 2n 1a","municipi":"Barcelona","codiPostal":"08001",
              "referenciaCadastral":"0000000AA0000A0001AA","importLloguerMensual":650},
             "documents":[{"tipus":"FORMULARI","nomFitxer":"HAB020SOL2_formulario.pdf","midaBytes":182311}],
             "declaracioResponsable":true}
            """.formatted(identificacio, naixement);
    }

    private static final String DNI = "\"tipusDocument\":\"DNI\",\"dni\":{\"numero\":\"00000000T\",\"idesp\":\"AAA000000\"}";

    @Test
    void dniRegistraLaSollicitud() throws Exception {
        mvc.perform(post(URL).contentType(MediaType.APPLICATION_JSON).content(sollicitud(DNI, LocalDate.now().minusYears(27))))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.justificant.numeroRegistre").exists())
                .andExpect(jsonPath("$.justificant.idServei").value("HAB020SOL2"));
        assertThat(repository.totes()).hasSize(1);
    }

    @Test
    void mesDe35AnysEsRebutja() throws Exception {
        mvc.perform(post(URL).contentType(MediaType.APPLICATION_JSON).content(sollicitud(DNI, LocalDate.now().minusYears(40))))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.camp").value("dataNaixement"));
        assertThat(repository.totes()).isEmpty();
    }

    @Test
    void nieAmbFormatIncorrecteEsRebutja() throws Exception {
        String nie = "\"tipusDocument\":\"NIE\",\"nie\":{\"numero\":\"123\",\"numeroSuport\":\"E00000000\"}";
        mvc.perform(post(URL).contentType(MediaType.APPLICATION_JSON).content(sollicitud(nie, LocalDate.now().minusYears(24))))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.camp").value("numeroDocument"));
    }

    @Test
    void dniSenseNumeroSuportEsRebutja() throws Exception {
        String dni = "\"tipusDocument\":\"DNI\",\"dni\":{\"numero\":\"00000000T\"}";
        mvc.perform(post(URL).contentType(MediaType.APPLICATION_JSON).content(sollicitud(dni, LocalDate.now().minusYears(24))))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.camp").value("numeroSuport"));
        assertThat(repository.totes()).isEmpty();
    }

    @Test
    void senseFormulariEsRebutja() throws Exception {
        String cos = sollicitud(DNI, LocalDate.now().minusYears(24)).replace("\"tipus\":\"FORMULARI\"", "\"tipus\":\"JUSTIFICANT_PAGAMENT\"");
        mvc.perform(post(URL).contentType(MediaType.APPLICATION_JSON).content(cos))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.camp").value("documents"));
        assertThat(repository.totes()).isEmpty();
    }

    /** Regressio incident HAB020SOL2: un NIE valid ha de registrar-se (abans 500 per NullPointerException). */
    @Test
    void nieValidRegistraLaSollicitud() throws Exception {
        String nie = "\"tipusDocument\":\"NIE\",\"nie\":{\"numero\":\"X0000000T\",\"numeroSuport\":\"E00000000\"}";
        mvc.perform(post(URL).contentType(MediaType.APPLICATION_JSON).content(sollicitud(nie, LocalDate.now().minusYears(24))))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.justificant.numeroRegistre").exists())
                .andExpect(jsonPath("$.justificant.idServei").value("HAB020SOL2"))
                .andExpect(jsonPath("$.justificant.nomSolicitant").value("Laia Prova"));
        assertThat(repository.totes()).hasSize(1);
    }

    @Test
    void nieSenseNumeroSuportEsRebutja() throws Exception {
        String nie = "\"tipusDocument\":\"NIE\",\"nie\":{\"numero\":\"X0000000T\"}";
        mvc.perform(post(URL).contentType(MediaType.APPLICATION_JSON).content(sollicitud(nie, LocalDate.now().minusYears(24))))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.camp").value("numeroSuport"));
        assertThat(repository.totes()).isEmpty();
    }

    @Test
    void nieDeMesDe35AnysEsRebutja() throws Exception {
        String nie = "\"tipusDocument\":\"NIE\",\"nie\":{\"numero\":\"X0000000T\",\"numeroSuport\":\"E00000000\"}";
        mvc.perform(post(URL).contentType(MediaType.APPLICATION_JSON).content(sollicitud(nie, LocalDate.now().minusYears(40))))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.camp").value("dataNaixement"));
        assertThat(repository.totes()).isEmpty();
    }
}
