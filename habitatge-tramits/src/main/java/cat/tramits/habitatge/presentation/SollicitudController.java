package cat.tramits.habitatge.presentation;

import cat.tramits.habitatge.business.SollicitudService;
import cat.tramits.habitatge.model.JustificantRegistre;
import cat.tramits.habitatge.model.Sollicitud;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.Map;

@RestController
@RequestMapping("/api/tramits/HAB020SOL2")
public class SollicitudController {

    private final SollicitudService service;
    public SollicitudController(SollicitudService service) {
        this.service = service;
    }

    @PostMapping("/enviament")
    public ResponseEntity<Map<String, Object>> enviar(@RequestBody Sollicitud sollicitud) {
        JustificantRegistre justificant = service.presentar(sollicitud);
        return ResponseEntity.status(HttpStatus.CREATED).body(Map.of("success", true, "justificant", justificant));
    }

    @GetMapping("/salut")
    public Map<String, String> salut() {
        return Map.of("status", "UP", "servei", SollicitudService.ID_SERVEI);
    }
}
